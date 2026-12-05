-- sql/016_gestion_villes_admin.sql
-- Gestion des villes depuis Mediskip Admin :
--   1) RPC SECURITY DEFINER public.recalculer_villes_pharmacies() (superadmin uniquement)
--   2) Trigger d'audit audit_admin sur public.villes (journaliser_action_admin())
--   3) Protection contre la suppression d'une ville : FK ON DELETE RESTRICT +
--      trigger BEFORE DELETE bloquant avec message explicite + retrait du droit DELETE
--      pour le rôle authenticated (désactivation uniquement via l'API).
--
-- Script idempotent : peut être réexécuté sans erreur.
-- À exécuter à la main dans l'éditeur SQL de Supabase, après sql/015_villes_et_position_pharmacies.sql.

-- ============================================================
-- 1. RPC SECURITY DEFINER : public.recalculer_villes_pharmacies()
--    Recalcule ville_id de toutes les pharmacies depuis (latitude, longitude)
--    sans toucher au texte historique pharmacies.ville ni à position_validee_le,
--    et retourne le nombre de pharmacies effectivement modifiées.
-- ============================================================

drop function if exists public.recalculer_villes_pharmacies();

create function public.recalculer_villes_pharmacies()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    v_nb_modifiees integer := 0;
begin
    if auth.uid() is null or not coalesce(public.is_superadmin(), false) then
        raise exception 'Accès refusé : opération réservée au superadmin.';
    end if;

    with calcul as (
        select
            p.id,
            public.determiner_ville_par_position(p.latitude, p.longitude) as nouvelle_ville_id
        from public.pharmacies p
    )
    update public.pharmacies p
    set ville_id = c.nouvelle_ville_id
    from calcul c
    where p.id = c.id
      and p.ville_id is distinct from c.nouvelle_ville_id;

    get diagnostics v_nb_modifiees = row_count;
    return v_nb_modifiees;
end;
$$;

revoke all on function public.recalculer_villes_pharmacies() from public, anon;
grant execute on function public.recalculer_villes_pharmacies() to authenticated;

-- ============================================================
-- 2. Audit des actions admin sur public.villes
--    Même modèle que le trigger audit_admin sur public.pharmacies.
-- ============================================================

drop trigger if exists audit_admin on public.villes;
create trigger audit_admin
    after insert or update or delete on public.villes
    for each row
    execute function public.journaliser_action_admin();

-- ============================================================
-- 3. Protection contre la suppression silencieuse d'une ville
--    - Remplace la FK ON DELETE SET NULL par ON DELETE RESTRICT
--    - Ajoute un trigger BEFORE DELETE bloquant s'il reste des pharmacies rattachées
--    - Retire le privilège DELETE au rôle authenticated (désactivation uniquement)
-- ============================================================

do $$
declare
    v_conname text;
begin
    for v_conname in
        select c.conname
        from pg_constraint c
        join pg_attribute a
          on a.attrelid = c.conrelid
         and a.attnum = any (c.conkey)
        where c.conrelid = 'public.pharmacies'::regclass
          and c.confrelid = 'public.villes'::regclass
          and c.contype = 'f'
          and a.attname = 'ville_id'
          and c.confdeltype <> 'r'
    loop
        execute format('alter table public.pharmacies drop constraint %I', v_conname);
    end loop;

    if not exists (
        select 1
        from pg_constraint c
        join pg_attribute a
          on a.attrelid = c.conrelid
         and a.attnum = any (c.conkey)
        where c.conrelid = 'public.pharmacies'::regclass
          and c.confrelid = 'public.villes'::regclass
          and c.contype = 'f'
          and a.attname = 'ville_id'
          and c.confdeltype = 'r'
    ) then
        alter table public.pharmacies
            add constraint pharmacies_ville_id_fkey
            foreign key (ville_id)
            references public.villes(id)
            on delete restrict;
    end if;
end;
$$;

create or replace function public.villes_bloquer_suppression_si_pharmacies()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    v_nb_pharmacies bigint;
begin
    select count(*)
    into v_nb_pharmacies
    from public.pharmacies p
    where p.ville_id = old.id;

    if v_nb_pharmacies > 0 then
        raise exception 'Impossible de supprimer la ville « % » : % pharmacie(s) y sont encore rattachée(s). Désactivez la ville à la place.',
            old.nom, v_nb_pharmacies
            using errcode = '23503';
    end if;

    return old;
end;
$$;

drop trigger if exists villes_bloquer_suppression_si_pharmacies on public.villes;
create trigger villes_bloquer_suppression_si_pharmacies
    before delete on public.villes
    for each row
    execute function public.villes_bloquer_suppression_si_pharmacies();

revoke all on function public.villes_bloquer_suppression_si_pharmacies() from public, anon, authenticated;

-- Désactivation uniquement côté API (lecture / ajout / modification pour superadmin via RLS)
revoke delete on table public.villes from public, anon, authenticated;

notify pgrst, 'reload schema';

-- ============================================================
-- Vérifications rapides (lecture seule, après exécution) :
-- 1) Triggers présents sur public.villes :
--    select tgname, pg_get_triggerdef(oid)
--    from pg_trigger
--    where tgrelid = 'public.villes'::regclass and not tgisinternal;
-- 2) FK pharmacies.ville_id -> villes.id en ON DELETE RESTRICT (confdeltype = 'r') :
--    select conname, confdeltype, pg_get_constraintdef(oid)
--    from pg_constraint
--    where conrelid = 'public.pharmacies'::regclass
--      and confrelid = 'public.villes'::regclass;
-- 3) Test de blocage DELETE sur Bafoussam (doit lever l'erreur 23503 sans rien supprimer) :
--    begin;
--      delete from public.villes where slug = 'bafoussam';
--    rollback;
-- ============================================================
