# Conventions SQL

Toute modification de la base (table, fonction, déclencheur, politique RLS, index, données de référence) est un fichier numéroté de ce dossier.

- Nom : `001_description.sql`, `002_description.sql`, etc. Le numéro fait trois chiffres et n'est jamais réutilisé.
- Chaque fichier est idempotent : on peut le réexécuter sans erreur (`drop ... if exists` avant chaque `create`, `create ... if not exists`, etc.).
- Il est exécuté **à la main** dans l'éditeur SQL de Supabase, dans l'ordre des numéros.
- Il est commité dans Git avec le changement correspondant.

Un fichier déjà appliqué ne se modifie pas : une correction donne un nouveau numéro.
