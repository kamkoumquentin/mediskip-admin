(async () => {
  const { url, anonKey } = await window.api.config();
  const root = document.getElementById('root');
  if (!url || !anonKey) {
    root.textContent = 'Configuration manquante : renseigne SUPABASE_URL et SUPABASE_ANON_KEY dans .env';
    return;
  }

  // Le jeton de session est rangé dans le coffre du système (via le processus principal).
  const sb = supabase.createClient(url, anonKey, {
    auth: {
      storage: {
        getItem: window.api.secure.get,
        setItem: window.api.secure.set,
        removeItem: window.api.secure.remove,
      },
      persistSession: true, autoRefreshToken: true, detectSessionInUrl: false,
    },
  });

  // Construit le DOM avec du texte (jamais innerHTML) : un nom de pharmacie
  // contenant du code HTML ou JavaScript s'affiche comme du texte, il ne s'exécute pas.
  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    n.append(...kids.filter((x) => x != null));
    return n;
  };
  const show = (...nodes) => root.replaceChildren(...nodes);

  // ---------- Socle commun des graphiques ----------
  // Chart.js garde son canvas et ses écouteurs : toute instance est détruite avant
  // d'être remplacée, et quand on quitte un écran.
  let graphiques = [];
  const detruireGraphiques = () => {
    for (const g of graphiques) g.destroy();
    graphiques = [];
  };
  const creerGraphique = (canvas, configuration) => {
    graphiques.push(new Chart(canvas, configuration));
  };

  Chart.defaults.font.family = 'Inter, system-ui, sans-serif';
  Chart.defaults.font.size = 12;
  Chart.defaults.color = '#1F2A27';

  const COULEURS = { vert: '#0F6E56', ocre: '#854F0B', rouge: '#791F1F', gris: '#888780', texte: '#1F2A27', discret: '#5F5E5A', grille: '#E3E1D8' };
  const COULEUR_TENDANCE = { vert: COULEURS.vert, gris: COULEURS.gris, rouge: COULEURS.rouge };

  // Une requête réseau rejetée devient un résultat en erreur, traité par l'appelant.
  const appeler = (requete) => Promise.resolve(requete)
    .catch((e) => ({ data: null, error: { message: e?.message ?? String(e) } }));

  const nombre = (v) => Number(v ?? 0).toLocaleString('fr-FR');
  const decimal = (v) => (v == null ? '—' : Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 2 }));
  const pourcent = (v) => (v == null ? '—' : `${Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`);
  const coordonnee = (v) => (v == null ? '—' : Number(v).toLocaleString('fr-FR', { minimumFractionDigits: 5, maximumFractionDigits: 5 }));
  const moyenneDe = (valeurs) => {
    const nombres = valeurs.filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
    return nombres.length ? nombres.reduce((s, v) => s + v, 0) / nombres.length : null;
  };

  // ---------- Socle commun Villes & Positions pharmacies ----------
  const TABLES_AUDIT = [
    ['pharmacies', 'Pharmacies'],
    ['villes', 'Villes'],
    ['medicaments', 'Médicaments'],
    ['offres', 'Offres'],
    ['pharmacie_horaires', 'Horaires'],
    ['pharmacie_fermetures', 'Fermetures'],
    ['pharmacie_gardes', 'Gardes'],
    ['messages', 'Messages'],
  ];
  const LIB_TABLE_AUDIT = Object.fromEntries(TABLES_AUDIT);

  function normaliserTexteVille(valeur) {
    return String(valeur ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim()
      .replace(/\s+/g, ' ');
  }

  function genererSlugVille(nom) {
    return String(nom ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  function parseNombreDecimal(valeur) {
    const brut = String(valeur ?? '').trim().replace(',', '.');
    if (!brut) return NaN;
    return Number(brut);
  }

  function distanceHaversineKm(lat1, lng1, lat2, lng2) {
    if (lat1 == null || lng1 == null || lat2 == null || lng2 == null) return null;
    const a1 = Number(lat1);
    const o1 = Number(lng1);
    const a2 = Number(lat2);
    const o2 = Number(lng2);
    if (![a1, o1, a2, o2].every(Number.isFinite)) return null;
    if (a1 < -90 || a1 > 90 || o1 < -180 || o1 > 180) return null;
    if (a2 < -90 || a2 > 90 || o2 < -180 || o2 > 180) return null;
    if ((a1 === 0 && o1 === 0) || (a2 === 0 && o2 === 0)) return null;
    const rad = Math.PI / 180;
    const cosVal = Math.cos(a1 * rad) * Math.cos(a2 * rad) * Math.cos((o2 - o1) * rad)
      + Math.sin(a1 * rad) * Math.sin(a2 * rad);
    return 6371 * Math.acos(Math.min(1, Math.max(-1, cosVal)));
  }

  function libellePositionSource(source) {
    const cle = String(source ?? '').trim().toLowerCase();
    if (cle === 'gps') return 'GPS';
    if (cle === 'carte') return 'Carte';
    if (cle === 'gps_ajuste') return 'GPS ajusté sur carte';
    if (cle === 'admin') return 'Administration';
    return 'Non renseignée';
  }

  function analyserPositionPharmacie(p, villesParId) {
    const validee = Boolean(p?.position_validee_le);
    const lat = p?.latitude == null || p.latitude === '' ? null : Number(p.latitude);
    const lng = p?.longitude == null || p.longitude === '' ? null : Number(p.longitude);
    const coordsManquantes = lat == null || lng == null
      || !Number.isFinite(lat) || !Number.isFinite(lng)
      || lat < -90 || lat > 90 || lng < -180 || lng > 180
      || (lat === 0 && lng === 0);

    const villesDisponibles = villesParId instanceof Map;
    const villeRattachee = p?.ville_id != null && villesDisponibles
      ? (villesParId.get(Number(p.ville_id)) ?? null)
      : null;

    let distanceCentreKm = null;
    const alertes = [];

    if (coordsManquantes) {
      alertes.push({ niveau: 'er', texte: 'Coordonnées manquantes ou (0, 0)' });
    } else if (p?.ville_id == null) {
      alertes.push({ niveau: 'er', texte: 'Hors rayon (aucune ville active rattachée)' });
    } else if (villesDisponibles) {
      if (!villeRattachee) {
        alertes.push({ niveau: 'er', texte: 'Hors rayon (ville rattachée introuvable)' });
      } else {
        distanceCentreKm = distanceHaversineKm(lat, lng, villeRattachee.latitude, villeRattachee.longitude);
        const rayonKm = Number(villeRattachee.rayon_km);
        if (villeRattachee.actif === false) {
          alertes.push({ niveau: 'er', texte: `Ville rattachée désactivée (${villeRattachee.nom})` });
        } else if (distanceCentreKm != null && Number.isFinite(rayonKm) && rayonKm > 0) {
          if (distanceCentreKm > rayonKm) {
            alertes.push({
              niveau: 'er',
              texte: `Hors rayon de ${villeRattachee.nom} (${decimal(distanceCentreKm)} km > ${decimal(rayonKm)} km)`,
            });
          } else if (distanceCentreKm > rayonKm * 0.8) {
            alertes.push({
              niveau: 'wa',
              texte: `Proche de la limite de ${villeRattachee.nom} (${decimal(distanceCentreKm)} km / ${decimal(rayonKm)} km, > 80 %)`,
            });
          }
        }
      }
    }

    const texteVille = String(p?.ville ?? '').trim();
    if (villeRattachee && texteVille && normaliserTexteVille(texteVille) !== normaliserTexteVille(villeRattachee.nom)) {
      alertes.push({
        niveau: 'wa',
        texte: `Texte « ${texteVille} » différent de la ville rattachée (${villeRattachee.nom})`,
      });
    }

    return { validee, coordsManquantes, villeRattachee, distanceCentreKm, alertes };
  }

  function traduireErreurBase(error, contexte = 'Opération') {
    const brut = String(error?.message ?? '').trim();
    const code = String(error?.code ?? '').trim();

    if (/impossible de rendre cette pharmacie visible/i.test(brut)) {
      if (/aucune ville couverte/i.test(brut)) {
        return 'Impossible de rendre cette pharmacie visible : sa position ne correspond à aucune ville active couverte.';
      }
      return 'Impossible de rendre cette pharmacie visible : sa position doit d’abord être validée sur la carte par la pharmacie.';
    }
    if (code === '23503') {
      if (/impossible de supprimer la ville/i.test(brut)) return brut;
      return 'Opération impossible : des pharmacies sont encore rattachées à cet élément. Désactivez-le plutôt que de le supprimer.';
    }
    if (code === '23505') {
      return 'Doublon détecté : une ville portant ce nom ou ce slug existe déjà.';
    }
    if (code === '23514') {
      return 'Valeurs hors limites : vérifiez la latitude (-90 à 90), la longitude (-180 à 180) et le rayon (1 à 100 km).';
    }
    if (
      code === '42501'
      || /permission denied|row-level security|acc[eè]s refus[eé]|superadmin|not authorized|jwt/i.test(brut)
    ) {
      return 'Droits insuffisants : cette opération est réservée au superadmin.';
    }
    if (/failed to fetch|networkerror|load failed|timeout/i.test(brut)) {
      return 'Erreur réseau : impossible de joindre le serveur. Vérifiez votre connexion et réessayez.';
    }
    return `${contexte} refusée : ${brut || 'erreur inconnue.'}`;
  }

  const dateDeIso = (valeur) => {
    const [a, m, j] = String(valeur ?? '').slice(0, 10).split('-').map(Number);
    return a && m && j ? new Date(a, m - 1, j) : null;
  };
  const isoJour = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const ajouterJours = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const etiquetteJour = (iso) => { const d = dateDeIso(iso); return d ? d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) : '—'; };
  const etiquetteDateComplete = (iso) => { const d = dateDeIso(iso); return d ? d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—'; };
  const etiquetteMois = (iso) => { const d = dateDeIso(iso); return d ? d.toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' }) : '—'; };

  // La fenêtre glissante est datée à Douala, comme les regroupements calculés en base.
  const dateDouala = () => dateDeIso(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date()));
  const bornesPeriode = (jours) => {
    const fin = dateDouala();
    return { debut: ajouterJours(fin, -jours), fin };
  };
  const sousTitrePeriode = (jours) => {
    const { debut, fin } = bornesPeriode(jours);
    return `du ${etiquetteDateComplete(isoJour(debut))} au ${etiquetteDateComplete(isoJour(fin))}, ${jours} jours`;
  };

  // Complète les périodes absentes du résultat, de la première à la dernière de la fenêtre.
  function completerJours(lignes, jours) {
    const { debut, fin } = bornesPeriode(jours);
    const parJour = new Map();
    let premiere = debut;
    let derniere = fin;
    for (const ligne of lignes) {
      const d = dateDeIso(ligne.periode);
      if (!d) continue;
      parJour.set(isoJour(d), ligne);
      if (d < premiere) premiere = d;
      if (d > derniere) derniere = d;
    }
    const resultat = [];
    for (let d = premiere; d <= derniere; d = ajouterJours(d, 1)) {
      const ligne = parJour.get(isoJour(d));
      resultat.push(ligne ? { ...ligne, periode: isoJour(d) } : { periode: isoJour(d), total: 0 });
    }
    return resultat;
  }

  const lundiDe = (d) => ajouterJours(d, -((d.getDay() + 6) % 7));
  function completerSemaines(lignes, jours, valeurAbsente) {
    const { debut, fin } = bornesPeriode(jours);
    const parSemaine = new Map();
    let premiere = lundiDe(debut);
    let derniere = lundiDe(fin);
    for (const ligne of lignes) {
      const d = dateDeIso(ligne.periode);
      if (!d) continue;
      const lundi = lundiDe(d);
      parSemaine.set(isoJour(lundi), ligne);
      if (lundi < premiere) premiere = lundi;
      if (lundi > derniere) derniere = lundi;
    }
    const resultat = [];
    for (let d = premiere; d <= derniere; d = ajouterJours(d, 7)) {
      const ligne = parSemaine.get(isoJour(d));
      resultat.push(ligne ? { ...ligne, periode: isoJour(d) } : { periode: isoJour(d), ...valeurAbsente });
    }
    return resultat;
  }

  function tendanceDe(variation) {
    if (variation == null || !Number.isFinite(Number(variation))) return 'gris';
    const v = Number(variation);
    return v > 10 ? 'vert' : v < -10 ? 'rouge' : 'gris';
  }

  // Le libellé visible est limité à 14 caractères puis réparti sur deux lignes ;
  // le nom complet reste dans l'infobulle et dans le tableau.
  function libelleDeuxLignes(texte) {
    const complet = String(texte ?? '—').trim() || '—';
    const court = complet.length > 14 ? `${complet.slice(0, 14)}…` : complet;
    const mots = court.split(/\s+/);
    if (mots.length === 1) return court;
    let coupe = 1;
    let ecart = Infinity;
    for (let i = 1; i < mots.length; i += 1) {
      const d = Math.abs(mots.slice(0, i).join(' ').length - mots.slice(i).join(' ').length);
      if (d < ecart) { ecart = d; coupe = i; }
    }
    return [mots.slice(0, coupe).join(' '), mots.slice(coupe).join(' ')];
  }

  function phraseBarres(lignes, total, jours, options) {
    const tete = lignes[0];
    if (!tete) return '';
    const part = tete.part ?? (total > 0 ? (tete.total * 100) / total : null);
    const debut = `« ${tete.nom} » arrive en tête avec ${nombre(tete.total)} ${options.unite}${part == null ? '' : ` (${pourcent(part)} ${options.partLibelle})`}`;
    if (!options.comparaison) return `${debut}.`;
    if (tete.variation == null) return `${debut}, nouveau sur la période.`;
    if (Math.abs(tete.variation) < 0.5) return `${debut}, stable par rapport aux ${jours} jours précédents.`;
    return `${debut}, en ${tete.variation > 0 ? 'hausse' : 'baisse'} de ${nombre(Math.round(Math.abs(tete.variation)))} % par rapport aux ${jours} jours précédents.`;
  }

  function phraseCourbe(lignes, unite) {
    const valeurs = lignes.map((l) => Number(l.total) || 0);
    const total = valeurs.reduce((s, v) => s + v, 0);
    if (total === 0) return `Aucune ${unite} sur la période.`;
    const milieu = Math.floor(valeurs.length / 2);
    const ancienne = valeurs.slice(0, milieu).reduce((s, v) => s + v, 0);
    const recente = valeurs.slice(milieu).reduce((s, v) => s + v, 0);
    if (ancienne === 0) {
      return recente === 0
        ? `Aucune ${unite} sur la période.`
        : `Toutes les ${unite} de la période se situent sur sa seconde moitié (${nombre(recente)}).`;
    }
    const pct = ((recente - ancienne) * 100) / ancienne;
    if (Math.abs(pct) < 0.5) return `Les ${unite} sont stables sur la seconde moitié de la période (${nombre(ancienne)} puis ${nombre(recente)}).`;
    return `Les ${unite} sont en ${pct > 0 ? 'hausse' : 'baisse'} de ${nombre(Math.round(Math.abs(pct)))} % sur la seconde moitié de la période (${nombre(ancienne)} puis ${nombre(recente)}).`;
  }

  function phrasePrix(lignes) {
    const valeurs = lignes.map((l) => (l.prix_median == null ? null : Number(l.prix_median)));
    const valides = valeurs.filter((v) => v != null);
    if (valides.length < 2) return '';
    const milieu = Math.floor(valeurs.length / 2);
    const ancienne = moyenneDe(valeurs.slice(0, milieu));
    const recente = moyenneDe(valeurs.slice(milieu));
    if (ancienne == null || recente == null) {
      return `Le prix médian est de ${nombre(Math.round(valides[valides.length - 1]))} FCFA sur la dernière semaine renseignée.`;
    }
    const pct = ((recente - ancienne) * 100) / ancienne;
    if (Math.abs(pct) < 0.5) return `Le prix médian est stable sur la seconde moitié de la période (${nombre(Math.round(recente))} FCFA en moyenne).`;
    return `Le prix médian a ${pct > 0 ? 'augmenté' : 'diminué'} de ${nombre(Math.round(Math.abs(pct)))} % sur la seconde moitié de la période (${nombre(Math.round(ancienne))} puis ${nombre(Math.round(recente))} FCFA en moyenne).`;
  }

  function picDe(lignes, valeurDe = (l) => Number(l.total) || 0) {
    let index = -1;
    let maximum = -Infinity;
    lignes.forEach((l, i) => {
      const v = valeurDe(l);
      if (v != null && Number.isFinite(Number(v)) && Number(v) > maximum) {
        maximum = Number(v);
        index = i;
      }
    });
    return index < 0 || maximum <= 0 ? null : { index, valeur: maximum, periode: lignes[index].periode };
  }

  const canvasGraphique = () => el('canvas', { 'aria-hidden': 'true', focusable: 'false' });
  const conteneurCanvas = (classe, canvas) => el('div', { class: `graphique ${classe}` }, canvas);
  const enteteTableau = (titres) => el('thead', {}, el('tr', {}, ...titres.map((t) => el('th', {}, t))));
  const tableauChiffres = (titres, lignes) => el('table', { class: 'plate' },
    enteteTableau(titres), el('tbody', {}, ...lignes));

  // Écrit la valeur au-dessus de chaque barre ou point. Une étiquette qui recouvrirait
  // une étiquette déjà posée est omise ; la valeur reste dans l'infobulle et le tableau.
  const pluginValeurs = {
    id: 'valeurs',
    afterDatasetsDraw(chart, _args, options) {
      const { ctx } = chart;
      const format = options?.format ?? ((v) => nombre(v));
      const sauter = new Set(options?.sauter ?? []);
      const pas = Math.max(1, Number(options?.pas) || 1);
      const placees = [];
      ctx.save();
      ctx.font = '12px Inter, system-ui, sans-serif';
      ctx.fillStyle = COULEURS.texte;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      const ecrire = (x, y, texte) => {
        const largeur = ctx.measureText(texte).width;
        const boite = { x: x - largeur / 2, y: y - 14, w: largeur, h: 14 };
        if (placees.some((b) => boite.x < b.x + b.w && boite.x + boite.w > b.x && boite.y < b.y + b.h && boite.y + boite.h > b.y)) return;
        placees.push(boite);
        ctx.fillText(texte, x, y);
      };
      chart.data.datasets.forEach((dataset, di) => {
        const meta = chart.getDatasetMeta(di);
        if (meta.hidden) return;
        meta.data.forEach((element, i) => {
          const valeur = dataset.data[i];
          if (valeur == null || sauter.has(i) || i % pas !== 0) return;
          ecrire(element.x, element.y - 4, format(valeur));
        });
      });
      ctx.restore();
    },
  };

  // Ligne pointillée de la moyenne, sous les séries, avec son étiquette au-dessus.
  const pluginMoyenne = {
    id: 'moyenne',
    beforeDatasetsDraw(chart, _args, options) {
      chart.$moyenne = null;
      const moyenne = moyenneDe(options?.valeurs ?? []);
      if (moyenne == null) return;
      const { ctx, chartArea, scales } = chart;
      const y = scales.y.getPixelForValue(moyenne);
      if (y < chartArea.top || y > chartArea.bottom) return;
      ctx.save();
      ctx.strokeStyle = COULEURS.discret;
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(chartArea.left, y);
      ctx.lineTo(chartArea.right, y);
      ctx.stroke();
      ctx.restore();
      chart.$moyenne = { y, moyenne };
    },
    afterDatasetsDraw(chart, _args, options) {
      const repere = chart.$moyenne;
      if (!repere) return;
      const { ctx, chartArea } = chart;
      const texte = `moyenne : ${options?.format ? options.format(repere.moyenne) : nombre(repere.moyenne)}`;
      ctx.save();
      ctx.font = '12px Inter, system-ui, sans-serif';
      const largeur = ctx.measureText(texte).width;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(chartArea.right - largeur - 10, repere.y - 16, largeur + 8, 15);
      ctx.fillStyle = COULEURS.discret;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(texte, chartArea.right - 4, repere.y - 2);
      ctx.restore();
    },
  };

  // Annotation du point le plus haut.
  const pluginPic = {
    id: 'pic',
    afterDraw(chart, _args, options) {
      if (!options?.texte) return;
      const meta = chart.getDatasetMeta(options.datasetIndex ?? 0);
      const point = meta.data[options.index];
      if (!point) return;
      const { ctx, chartArea } = chart;
      ctx.save();
      ctx.font = '12px Inter, system-ui, sans-serif';
      const largeur = ctx.measureText(options.texte).width;
      const x = Math.min(Math.max(point.x - largeur / 2, chartArea.left + 4), chartArea.right - largeur - 12);
      const y = Math.max(point.y - 26, chartArea.top + 16);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(x - 4, y - 13, largeur + 8, 17);
      ctx.strokeStyle = COULEURS.ocre;
      ctx.lineWidth = 1;
      ctx.strokeRect(x - 4, y - 13, largeur + 8, 17);
      ctx.fillStyle = COULEURS.ocre;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(options.texte, x, y);
      ctx.restore();
    },
  };

  function legendeTendance(note) {
    return el('div', { class: 'legende-tendance' },
      el('span', {}, el('span', { class: 'puce puce--vert', 'aria-hidden': 'true' }), 'En hausse de plus de 10 %'),
      el('span', {}, el('span', { class: 'puce puce--gris', 'aria-hidden': 'true' }), 'Stable ou sans comparaison'),
      el('span', {}, el('span', { class: 'puce puce--rouge', 'aria-hidden': 'true' }), 'En baisse de plus de 10 %'),
      note ? el('span', { class: 'commentaire-graphique' }, note) : null);
  }

  function sectionMessage(titre, sousTitre, texte) {
    return el('section', { class: 'card carte-graphique' },
      el('h2', {}, titre),
      sousTitre ? el('p', { class: 'sous-titre' }, sousTitre) : null,
      el('p', { class: 'info' }, texte));
  }

  function sectionGraphique({ titre, sousTitre, lecture, graphique, legende, tableau, commentaire }) {
    return el('section', { class: 'card carte-graphique' },
      el('h2', {}, titre),
      sousTitre ? el('p', { class: 'sous-titre' }, sousTitre) : null,
      lecture ? el('p', { class: 'lecture' }, lecture) : null,
      graphique,
      legende ?? null,
      tableau ? el('details', { class: 'chiffres' }, el('summary', {}, 'Voir les chiffres'), tableau) : null,
      commentaire ? el('p', { class: 'commentaire-graphique' }, 'Comment lire ce graphique : ', commentaire) : null);
  }

  function blocBarres({ titre, jours, lignes, total, unite, partLibelle, enteteNom, axeX, comparaison, couleurFixe, noteComparaison }) {
    const sousTitre = sousTitrePeriode(jours);
    if (!lignes.length) return sectionMessage(titre, sousTitre, 'Aucune donnée sur cette période');
    if (!(Number(total) >= 10)) {
      return sectionMessage(titre, sousTitre, `Pas assez de données sur cette période pour en tirer une tendance (${nombre(total)} ${unite}).`);
    }
    const lecture = phraseBarres(lignes, Number(total), jours, { unite, partLibelle, comparaison });
    const couleurs = lignes.map((l) => couleurFixe ?? COULEUR_TENDANCE[tendanceDe(l.variation)]);
    const canvas = canvasGraphique();
    creerGraphique(canvas, {
      type: 'bar',
      data: {
        labels: lignes.map((l) => libelleDeuxLignes(l.nom)),
        datasets: [{
          data: lignes.map((l) => l.total),
          backgroundColor: couleurs,
          borderColor: couleurs,
          borderWidth: 1,
          maxBarThickness: 72,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 26 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: COULEURS.texte,
            padding: 10,
            titleFont: { size: 13 },
            bodyFont: { size: 12 },
            callbacks: {
              title: (items) => lignes[items[0].dataIndex].nom,
              label: (item) => {
                const ligne = lignes[item.dataIndex];
                const textes = [`Total : ${nombre(ligne.total)} ${unite}`];
                if (ligne.part != null) textes.push(`Part ${partLibelle} : ${pourcent(ligne.part)}`);
                if (comparaison) {
                  textes.push(`Période précédente : ${ligne.precedent == null ? '—' : nombre(ligne.precedent)}`);
                  textes.push(`Variation : ${ligne.variation == null ? 'nouveau sur la période' : `${ligne.variation > 0 ? '+' : ''}${decimal(ligne.variation)} %`}`);
                } else {
                  textes.push('Comparaison indisponible');
                }
                return textes;
              },
            },
          },
          valeurs: { pas: 1 },
        },
        scales: {
          x: {
            title: { display: true, text: axeX, font: { size: 12 }, color: COULEURS.discret },
            ticks: { font: { size: 12 }, color: COULEURS.texte, autoSkip: false, maxRotation: 0, minRotation: 0 },
            grid: { display: false },
          },
          y: {
            beginAtZero: true,
            title: { display: true, text: `Nombre de ${unite}`, font: { size: 12 }, color: COULEURS.discret },
            ticks: { font: { size: 12 }, color: COULEURS.texte, precision: 0 },
            grid: { color: COULEURS.grille },
          },
        },
      },
      plugins: [pluginValeurs],
    });
    const titreValeur = unite.charAt(0).toUpperCase() + unite.slice(1);
    const tableau = tableauChiffres(
      [enteteNom, titreValeur, 'Part', 'Période précédente', 'Variation'],
      lignes.map((l) => el('tr', {},
        el('td', {}, l.nom),
        el('td', {}, nombre(l.total)),
        el('td', {}, l.part == null ? '—' : pourcent(l.part)),
        el('td', {}, comparaison ? (l.precedent == null ? '—' : nombre(l.precedent)) : '—'),
        el('td', {}, !comparaison ? '—' : (l.variation == null ? 'nouveau' : `${l.variation > 0 ? '+' : ''}${decimal(l.variation)} %`)))));
    return sectionGraphique({
      titre,
      sousTitre,
      lecture,
      graphique: conteneurCanvas('graphique--barres', canvas),
      legende: legendeTendance(noteComparaison),
      tableau,
      commentaire: comparaison
        ? 'Chaque barre représente le nombre sur la période. La couleur indique l\'évolution par rapport à la période précédente de même durée ; le nom complet est dans l\'infobulle.'
        : 'Chaque barre représente le nombre sur la période. La comparaison avec la période précédente est indisponible ; le nom complet est dans l\'infobulle.',
    });
  }

  function blocCourbe({ titre, jours, lignes, unite, libelleSerie, couleur, remplissage, axeX, enteteValeur }) {
    const sousTitre = sousTitrePeriode(jours);
    const total = lignes.reduce((s, l) => s + (Number(l.total) || 0), 0);
    if (!(total >= 10)) {
      return sectionMessage(titre, sousTitre, `Pas assez de données sur cette période pour en tirer une tendance (${nombre(total)} ${unite}).`);
    }
    const lecture = phraseCourbe(lignes, unite);
    const valeurs = lignes.map((l) => Number(l.total) || 0);
    const sommet = picDe(lignes);
    const pasEtiquettes = lignes.length > 45 ? Math.ceil(lignes.length / 20) : 1;
    const canvas = canvasGraphique();
    creerGraphique(canvas, {
      type: 'line',
      data: {
        labels: lignes.map((l) => etiquetteJour(l.periode)),
        datasets: [{
          label: libelleSerie,
          data: valeurs,
          borderColor: couleur,
          backgroundColor: remplissage,
          fill: true,
          tension: 0.25,
          pointRadius: 3,
          pointHitRadius: 12,
          borderWidth: 2,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { top: 26 } },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: COULEURS.texte,
            padding: 10,
            titleFont: { size: 13 },
            bodyFont: { size: 12 },
            callbacks: {
              title: (items) => etiquetteDateComplete(lignes[items[0].dataIndex].periode),
              label: (item) => `${nombre(item.parsed.y)} ${unite}`,
            },
          },
          valeurs: { pas: pasEtiquettes, sauter: sommet ? [sommet.index] : [] },
          moyenne: { valeurs, format: (v) => Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) },
          pic: sommet ? { index: sommet.index, datasetIndex: 0, texte: `pic : ${etiquetteJour(sommet.periode)}, ${nombre(sommet.valeur)} ${unite}` } : { texte: null },
        },
        scales: {
          x: {
            title: { display: true, text: axeX, font: { size: 12 }, color: COULEURS.discret },
            ticks: { font: { size: 12 }, color: COULEURS.texte, maxRotation: 0, autoSkip: true, maxTicksLimit: 12 },
            grid: { display: false },
          },
          y: {
            beginAtZero: true,
            title: { display: true, text: `Nombre de ${unite}`, font: { size: 12 }, color: COULEURS.discret },
            ticks: { font: { size: 12 }, color: COULEURS.texte, precision: 0 },
            grid: { color: COULEURS.grille },
          },
        },
      },
      plugins: [pluginValeurs, pluginMoyenne, pluginPic],
    });
    const tableau = tableauChiffres(
      ['Période', enteteValeur ?? (unite.charAt(0).toUpperCase() + unite.slice(1))],
      lignes.map((l) => el('tr', {}, el('td', {}, etiquetteDateComplete(l.periode)), el('td', {}, nombre(l.total)))));
    return sectionGraphique({
      titre,
      sousTitre,
      lecture,
      graphique: conteneurCanvas('graphique--courbe', canvas),
      tableau,
      commentaire: 'Chaque point est le total d\'une journée ou d\'une semaine. La ligne pointillée donne la moyenne par période ; le point annoté est le plus haut.',
    });
  }

  function blocPrix({ titre, lignes }) {
    const jours = 90;
    const sousTitre = sousTitrePeriode(jours);
    const medianes = lignes.map((l) => (l.prix_median == null ? null : Number(l.prix_median)));
    if (medianes.filter((v) => v != null).length < 2) {
      return sectionMessage(titre, sousTitre, 'Historique en cours de constitution');
    }
    const lecture = phrasePrix(lignes);
    const sommet = picDe(lignes, (l) => (l.prix_median == null ? null : Number(l.prix_median)));
    const canvas = canvasGraphique();
    creerGraphique(canvas, {
      type: 'line',
      data: {
        labels: lignes.map((l) => etiquetteJour(l.periode)),
        datasets: [
          {
            label: 'Médiane',
            data: medianes,
            borderColor: COULEURS.vert, backgroundColor: COULEURS.vert, tension: 0.25, pointRadius: 3, borderWidth: 2,
          },
          {
            label: 'Minimum',
            data: lignes.map((l) => (l.prix_min == null ? null : Number(l.prix_min))),
            borderColor: COULEURS.ocre, backgroundColor: COULEURS.ocre, tension: 0.25, pointRadius: 3, borderWidth: 2,
          },
          {
            label: 'Maximum',
            data: lignes.map((l) => (l.prix_max == null ? null : Number(l.prix_max))),
            borderColor: COULEURS.rouge, backgroundColor: COULEURS.rouge, tension: 0.25, pointRadius: 3, borderWidth: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { top: 26 } },
        plugins: {
          legend: { display: true, position: 'bottom', labels: { font: { size: 12 }, color: COULEURS.texte, boxWidth: 12 } },
          tooltip: {
            backgroundColor: COULEURS.texte,
            padding: 10,
            titleFont: { size: 13 },
            bodyFont: { size: 12 },
            callbacks: {
              title: (items) => etiquetteDateComplete(lignes[items[0].dataIndex].periode),
              label: (item) => `${item.dataset.label} : ${item.parsed.y == null ? '—' : `${nombre(item.parsed.y)} FCFA`}`,
            },
          },
          valeurs: { pas: 1, sauter: sommet ? [sommet.index] : [] },
          moyenne: { valeurs: medianes, format: (v) => `${nombre(v)} FCFA` },
          pic: sommet ? { index: sommet.index, datasetIndex: 0, texte: `pic : ${etiquetteJour(sommet.periode)}, ${nombre(sommet.valeur)} FCFA` } : { texte: null },
        },
        scales: {
          x: {
            title: { display: true, text: 'Semaine', font: { size: 12 }, color: COULEURS.discret },
            ticks: { font: { size: 12 }, color: COULEURS.texte, maxRotation: 0, autoSkip: true, maxTicksLimit: 14 },
            grid: { display: false },
          },
          y: {
            beginAtZero: true,
            title: { display: true, text: 'Prix (FCFA)', font: { size: 12 }, color: COULEURS.discret },
            ticks: { font: { size: 12 }, color: COULEURS.texte },
            grid: { color: COULEURS.grille },
          },
        },
      },
      plugins: [pluginValeurs, pluginMoyenne, pluginPic],
    });
    const tableau = tableauChiffres(
      ['Période', 'Médiane (FCFA)', 'Minimum (FCFA)', 'Maximum (FCFA)'],
      lignes.map((l) => el('tr', {},
        el('td', {}, etiquetteDateComplete(l.periode)),
        el('td', {}, l.prix_median == null ? '—' : nombre(l.prix_median)),
        el('td', {}, l.prix_min == null ? '—' : nombre(l.prix_min)),
        el('td', {}, l.prix_max == null ? '—' : nombre(l.prix_max)))));
    return sectionGraphique({
      titre,
      sousTitre,
      lecture,
      graphique: conteneurCanvas('graphique--prix', canvas),
      tableau,
      commentaire: 'Chaque point est la valeur d\'une semaine. La ligne pointillée est la moyenne de la médiane ; les semaines sans offre sont laissées vides.',
    });
  }

  // ---------- Nettoyage d'écran et badge Messages ----------
  // Chaque écran peut poser ici sa fonction d'arrêt : elle retire son canal
  // temps réel et invalide ses chargements en cours quand on le quitte.
  let arreterEcran = () => {};
  let badgeMessages = null;
  let canalBadge = null;
  let generationBadge = 0;
  let numeroCanal = 0;

  function majBadge(total, alertes = 0) {
    if (!badgeMessages) return;
    if (total > 0) {
      badgeMessages.className = 'badge-nav';
      badgeMessages.hidden = false;
      badgeMessages.textContent = total > 99 ? '99+' : String(total);
      badgeMessages.title = `${total} message${total > 1 ? 's' : ''} non lu${total > 1 ? 's' : ''}`
        + (alertes > 0 ? ` · ${alertes} modification${alertes > 1 ? 's' : ''} à vérifier` : '');
    } else if (alertes > 0) {
      badgeMessages.className = 'badge-nav badge-nav--alerte';
      badgeMessages.hidden = false;
      badgeMessages.textContent = '✎';
      badgeMessages.title = `${alertes} conversation${alertes > 1 ? 's' : ''} avec un message modifié ou supprimé`;
    } else {
      badgeMessages.className = 'badge-nav';
      badgeMessages.hidden = true;
      badgeMessages.textContent = '0';
      badgeMessages.title = '';
    }
  }

  function majBadgeIndisponible() {
    if (!badgeMessages) return;
    badgeMessages.className = 'badge-nav';
    badgeMessages.hidden = false;
    badgeMessages.textContent = '!';
    badgeMessages.title = 'Nombre de messages non lus indisponible';
  }

  async function chargerBadge() {
    const generation = generationBadge;
    const { data, error } = await appeler(
      sb.from('conversations').select('non_lus_admin, alerte_modification_admin')
    );
    if (generation !== generationBadge) return;
    if (error) { majBadgeIndisponible(); return; }
    const total = (data ?? []).reduce((somme, c) => somme + Number(c.non_lus_admin ?? 0), 0);
    const alertes = (data ?? []).filter((c) => Boolean(c.alerte_modification_admin)).length;
    majBadge(total, alertes);
  }

  async function arreterBadge() {
    generationBadge++;
    const canal = canalBadge;
    canalBadge = null;
    badgeMessages = null;
    if (canal) await sb.removeChannel(canal);
  }

  function demarrerBadge() {
    generationBadge++;
    chargerBadge();
    numeroCanal++;
    canalBadge = sb.channel('badge-messages-' + numeroCanal)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'conversations' }, chargerBadge)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'conversations' }, chargerBadge)
      .subscribe((statut) => {
        if (statut === 'SUBSCRIBED') chargerBadge();
        else if (statut === 'CHANNEL_ERROR' || statut === 'TIMED_OUT') majBadgeIndisponible();
      });
  }

  // ---------- Connexion ----------
  function showLogin(message = '') {
    const msg = el('p', { class: 'msg' }, message);
    const email = el('input', { type: 'email', required: '', autocomplete: 'username' });
    const pass = el('input', { type: 'password', required: '', autocomplete: 'current-password' });
    const form = el('form', { class: 'form', onsubmit: async (e) => {
      e.preventDefault(); msg.textContent = '';
      const { error } = await sb.auth.signInWithPassword({ email: email.value, password: pass.value });
      if (error) { msg.textContent = 'Identifiants incorrects.'; return; }
      await entrer();
    } },
      el('label', {}, 'Email', email), el('label', {}, 'Mot de passe', pass),
      el('button', { class: 'btn pri', type: 'submit' }, 'Se connecter'), msg);
    show(el('div', { class: 'login' }, el('div', { class: 'card' }, el('h1', {}, 'Mediskip Admin'), form)));
  }

  // Double authentification : demandée seulement si un facteur TOTP est enrôlé.
  async function showMfa() {
    const { data: f } = await sb.auth.mfa.listFactors();
    const factor = f?.totp?.[0];
    const msg = el('p', { class: 'msg' });
    const code = el('input', { inputmode: 'numeric', maxlength: '6', required: '', autocomplete: 'one-time-code' });
    const form = el('form', { class: 'form', onsubmit: async (e) => {
      e.preventDefault(); msg.textContent = '';
      const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code.value });
      if (error) { msg.textContent = 'Code incorrect.'; return; }
      await entrer();
    } },
      el('p', { class: 'info' }, 'Saisis le code à 6 chiffres de ton application d\'authentification.'),
      el('label', {}, 'Code', code), el('button', { class: 'btn pri', type: 'submit' }, 'Valider'), msg);
    show(el('div', { class: 'login' }, el('div', { class: 'card' }, el('h1', {}, 'Vérification'), form)));
  }

  // Ce contrôle sert au confort (message clair). La vraie barrière, ce sont les règles RLS.
  async function entrer() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return showLogin();
    const { data: aal } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal?.nextLevel === 'aal2' && aal.currentLevel !== 'aal2') return showMfa();
    if (session.user.app_metadata?.role !== 'superadmin') {
      await sb.auth.signOut();
      return showLogin('Ce compte n\'a pas accès à l\'administration.');
    }
    showApp();
  }

  // ---------- Coquille de l'application ----------
  function showApp() {
    const main = el('main', { class: 'main' });
    const barreRetour = el('div', { class: 'bar', hidden: '' });
    const content = el('div', { class: 'zone-onglet' });
    main.append(barreRetour, content);

    const vues = { 'Tableau de bord': vueTableauDeBord, 'Pharmacies': vuePharmacies, 'Villes': vueVilles, 'Utilisateurs': vueUtilisateurs, 'Activité utilisateur': vueActiviteUtilisateur, 'Messages': vueMessages, 'Médicaments': vueMedicaments, 'Abonnements': vueAbonnements, 'Statistiques': vueStatistiques, 'Analyses': vueAnalyses, 'Diagnostic de compte': vueDiagnosticCompte, 'Santé RLS': vueSanteRls, 'Anomalies': vueAnomalies, 'Fiche pharmacie': vueFichePharmacie, 'Journal d\'audit': vueAudit };
    const boutons = {};
    const side = el('nav', { class: 'side' }, el('p', { class: 'brand' }, 'Mediskip Admin'));

    const historiqueNavigation = [];
    let vueCourante = null;

    function majBarreRetour(nomVue) {
      if (historiqueNavigation.length === 0 || nomVue === 'Fiche pharmacie') {
        barreRetour.hidden = true;
        barreRetour.replaceChildren();
        return;
      }
      const precedente = historiqueNavigation[historiqueNavigation.length - 1];
      barreRetour.hidden = false;
      barreRetour.replaceChildren(
        el('button', {
          class: 'btn',
          type: 'button',
          title: `Revenir à ${precedente.nom}`,
          onclick: retourArriere,
        }, `← Retour (${precedente.nom})`));
    }

    function retourArriere() {
      if (!historiqueNavigation.length) return;
      const precedente = historiqueNavigation.pop();
      aller(precedente.nom, { ...(precedente.options ?? {}), _estRetour: true });
    }

    function aller(nom, options = {}) {
      if (!options._estRetour && vueCourante && vueCourante.nom !== nom) {
        historiqueNavigation.push({ nom: vueCourante.nom, options: vueCourante.options });
        if (historiqueNavigation.length > 30) historiqueNavigation.shift();
      }
      const optionsVue = { ...options };
      delete optionsVue._estRetour;
      vueCourante = { nom, options: optionsVue };

      arreterEcran();
      arreterEcran = () => {};
      detruireGraphiques();
      for (const [n, b] of Object.entries(boutons)) b.classList.toggle('on', n === nom);
      majBarreRetour(nom);
      vues[nom](content, aller, {
        ...optionsVue,
        _retourArriere: () => (historiqueNavigation.length > 0 ? retourArriere() : aller(optionsVue.retour ?? 'Pharmacies')),
      });
    }

    const onKeyDown = (e) => {
      if (e.altKey && e.key === 'ArrowLeft' && historiqueNavigation.length > 0) {
        e.preventDefault();
        retourArriere();
      }
    };
    const onMouseUp = (e) => {
      if (e.button === 3 && historiqueNavigation.length > 0) {
        e.preventDefault();
        retourArriere();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mouseup', onMouseUp);

    for (const nom of ['Tableau de bord', 'Pharmacies', 'Villes', 'Utilisateurs', 'Messages', 'Médicaments', 'Abonnements', 'Statistiques', 'Analyses', 'Diagnostic de compte', 'Santé RLS', 'Anomalies', 'Journal d\'audit']) {
      if (nom === 'Messages') {
        badgeMessages = el('span', { class: 'badge-nav', hidden: '' });
        boutons[nom] = el('button', { class: 'nav nav-messages', onclick: () => aller(nom) },
          el('span', {}, nom), badgeMessages);
      } else {
        boutons[nom] = el('button', { class: 'nav', disabled: nom in vues ? null : '', onclick: () => aller(nom) }, nom);
      }
      side.append(boutons[nom]);
    }
    side.append(el('div', { class: 'grow' }),
      el('button', { class: 'nav', onclick: async () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('mouseup', onMouseUp);
        arreterEcran();
        arreterEcran = () => {};
        await arreterBadge();
        await sb.auth.signOut();
        showLogin();
      } }, 'Se déconnecter'));
    show(el('div', { class: 'app' }, side, main));
    aller('Tableau de bord');
    demarrerBadge();
  }

  // ---------- Écran Tableau de bord ----------
  function vueTableauDeBord(content, aller) {
    const msg = el('div', { class: 'msg' });
    const valeurs = {};
    const tachesBox = el('div');
    const activiteBox = el('div');

    // Toutes les dates sont calculées en local : aucune conversion UTC sur les colonnes date.
    const debutJour = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const ecrire = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const lire = (iso) => { const [a, m, j] = iso.split('-').map(Number); return new Date(a, m - 1, j); };
    const base = debutJour();
    const aujourdhui = ecrire(base);
    const dans30 = ecrire(new Date(base.getFullYear(), base.getMonth(), base.getDate() + 30));
    const debutIso = base.toISOString();

    const LIB = { INSERT: ['Création', 'ok'], UPDATE: ['Modification', 'wa'], DELETE: ['Suppression', 'er'] };

    function carte(cle, libelle) {
      valeurs[cle] = el('h2', {}, '…');
      return el('div', { class: 'card' }, valeurs[cle], el('p', { class: 'info' }, libelle));
    }

    function ligneTache(t) {
      return el('tr', { onclick: () => aller(t.cible, t.options) },
        el('td', {}, t.nom ?? '—'),
        el('td', {}, el('span', { class: 'b ' + t.classe }, t.badge)),
        el('td', {}, el('button', { class: 'btn', onclick: (e) => { e.stopPropagation(); aller(t.cible, t.options); } }, 'Ouvrir')));
    }

    async function charger() {
      const requetes = [
        sb.from('pharmacies').select('*', { count: 'exact', head: true }).eq('statut', 'en_attente'),
        sb.from('pharmacies').select('*', { count: 'exact', head: true }).eq('statut', 'actif'),
        sb.from('pharmacies').select('*', { count: 'exact', head: true }).eq('statut', 'suspendu'),
        sb.from('pharmacies').select('*', { count: 'exact', head: true }).eq('visible', true),
        sb.from('pharmacies').select('*', { count: 'exact', head: true }).lt('abonnement_expire_le', aujourdhui),
        sb.from('pharmacies').select('*', { count: 'exact', head: true })
          .gte('abonnement_expire_le', aujourdhui).lte('abonnement_expire_le', dans30),
        sb.from('historiquerecherche').select('*', { count: 'exact', head: true }).gte('created_at', debutIso),
        sb.from('historiqueanonyme').select('*', { count: 'exact', head: true }).eq('date', aujourdhui),
        sb.from('pharmacies').select('id, nom, statut, abonnement_expire_le').order('nom'),
        sb.from('pharmacie_horaires').select('id_pharmacie'),
        sb.from('audit_log').select('created_at, actor_email, action, table_name')
          .order('created_at', { ascending: false }).limit(5),
      ];
      // Un rejet réseau isolé ne doit pas empêcher l'affichage des autres blocs.
      const resultats = await Promise.all(requetes.map((q) => Promise.resolve(q)
        .catch((e) => ({ error: { message: e?.message ?? String(e) } }))));
      const [attente, actives, suspendues, visibles, expirees, proches, recherches, anonymes,
        pharmacies, horaires, audit] = resultats;

      const erreurs = [];
      const poser = (cle, resultat, source) => {
        if (resultat.error) {
          erreurs.push(`${source} : ${resultat.error.message}`);
          valeurs[cle].textContent = '—';
          return;
        }
        valeurs[cle].textContent = String(resultat.count ?? 0);
      };

      poser('attente', attente, 'Pharmacies en attente');
      poser('actives', actives, 'Pharmacies actives');
      poser('suspendues', suspendues, 'Pharmacies suspendues');
      poser('visibles', visibles, 'Pharmacies visibles');
      poser('expirees', expirees, 'Abonnements expirés');
      poser('proches', proches, 'Abonnements expirant sous 30 jours');

      if (recherches.error || anonymes.error) {
        if (recherches.error) erreurs.push('Recherches (historique) : ' + recherches.error.message);
        if (anonymes.error) erreurs.push('Recherches anonymes : ' + anonymes.error.message);
        valeurs.recherches.textContent = '—';
      } else {
        valeurs.recherches.textContent = String((recherches.count ?? 0) + (anonymes.count ?? 0));
      }

      let taches = [];
      let incomplet = false;
      if (pharmacies.error) {
        incomplet = true;
        erreurs.push('Pharmacies (à traiter) : ' + pharmacies.error.message);
      } else {
        const enAttente = pharmacies.data
          .filter((p) => p.statut === 'en_attente')
          .sort((a, b) => (a.nom ?? '').localeCompare(b.nom ?? '', 'fr', { sensitivity: 'base' }))
          .map((p) => ({
            nom: p.nom,
            badge: 'En attente',
            classe: 'wa',
            cible: 'Pharmacies',
            options: { statut: 'en_attente' },
          }));

        const abonnements = pharmacies.data
          .filter((p) => p.abonnement_expire_le && p.abonnement_expire_le <= dans30)
          .sort((a, b) => a.abonnement_expire_le.localeCompare(b.abonnement_expire_le))
          .map((p) => {
            const expire = p.abonnement_expire_le < aujourdhui;
            const date = lire(p.abonnement_expire_le).toLocaleDateString('fr-FR');
            return {
              nom: p.nom,
              badge: `${expire ? 'Expiré le' : 'Expire le'} ${date}`,
              classe: expire ? 'er' : 'wa',
              cible: 'Abonnements',
            };
          });

        let sansHoraire = [];
        if (horaires.error) {
          incomplet = true;
          erreurs.push('Horaires des pharmacies : ' + horaires.error.message);
        } else {
          const avecHoraire = new Set(horaires.data.map((h) => h.id_pharmacie).filter((id) => id != null));
          sansHoraire = pharmacies.data
            .filter((p) => !avecHoraire.has(p.id))
            .sort((a, b) => (a.nom ?? '').localeCompare(b.nom ?? '', 'fr', { sensitivity: 'base' }))
            .map((p) => ({ nom: p.nom, badge: 'Sans horaire', classe: 'wa', cible: 'Pharmacies' }));
        }
        taches = [...enAttente, ...sansHoraire, ...abonnements];
      }

      tachesBox.replaceChildren(taches.length
        ? el('table', { class: 'plate' },
            el('thead', {}, el('tr', {}, ...['Pharmacie', 'À traiter', ''].map((h) => el('th', {}, h)))),
            el('tbody', {}, ...taches.map(ligneTache)))
        : el('p', { class: 'info' }, incomplet ? 'Liste incomplète : voir l\'erreur ci-dessus.' : 'Rien à traiter.'));

      if (audit.error) {
        erreurs.push('Activité récente : ' + audit.error.message);
        activiteBox.replaceChildren(el('p', { class: 'info' }, 'Activité indisponible.'));
      } else if (!audit.data.length) {
        activiteBox.replaceChildren(el('p', { class: 'info' }, 'Aucune activité récente.'));
      } else {
        activiteBox.replaceChildren(el('table', { class: 'plate' },
          el('thead', {}, el('tr', {}, ...['Date', 'Acteur', 'Action', 'Table'].map((h) => el('th', {}, h)))),
          el('tbody', {}, ...audit.data.map((l) => {
            const [lib, cl] = LIB[l.action] ?? [l.action, 'wa'];
            return el('tr', {},
              el('td', {}, new Date(l.created_at).toLocaleString('fr-FR')),
              el('td', {}, l.actor_email ?? '—'),
              el('td', {}, el('span', { class: 'b ' + cl }, lib)),
              el('td', {}, LIB_TABLE_AUDIT[l.table_name] ?? l.table_name ?? '—'));
          }))));
      }

      msg.replaceChildren(...erreurs.map((e) => el('p', {}, e)));
    }

    content.replaceChildren(
      el('div', { class: 'top' }, el('h1', {}, 'Tableau de bord')),
      el('div', { class: 'bar' },
        carte('attente', 'Pharmacies en attente'),
        carte('actives', 'Pharmacies actives'),
        carte('suspendues', 'Pharmacies suspendues'),
        carte('visibles', 'Pharmacies visibles'),
        carte('expirees', 'Abonnements expirés'),
        carte('proches', 'Expirent sous 30 jours'),
        carte('recherches', 'Recherches aujourd\'hui')),
      msg,
      el('section', { class: 'card' }, el('h2', {}, 'À traiter'), tachesBox),
      el('section', { class: 'card' },
        el('div', { class: 'top' }, el('h2', {}, 'Activité récente'),
          el('button', { class: 'btn', onclick: () => aller('Journal d\'audit') }, 'Voir le journal')),
        activiteBox));
    charger();
  }

  // ---------- Écran Pharmacies ----------
  function vuePharmacies(content, aller, options) {
    let rows = [];
    let villesParId = new Map();
    const msg = el('p', { class: 'msg', role: 'alert' });
    const search = el('input', { placeholder: 'Nom ou ville', oninput: draw });
    const statut = el('select', { onchange: draw },
      el('option', { value: '' }, 'Tous'),
      el('option', { value: 'en_attente' }, 'En attente'),
      el('option', { value: 'actif' }, 'Actif'),
      el('option', { value: 'suspendu' }, 'Suspendu'));
    const filtrePosition = el('select', { onchange: draw },
      el('option', { value: '' }, 'Toutes'),
      el('option', { value: 'non_validee' }, 'Position non validée'),
      el('option', { value: 'suspecte' }, 'Position suspecte'),
      el('option', { value: 'validee' }, 'Position validée'));
    if (options?.statut) statut.value = options.statut;
    const tbody = el('tbody');

    // Dates calculées en local : aucune conversion UTC sur les colonnes date.
    const debutJour = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
    const lire = (iso) => { const [a, m, j] = iso.split('-').map(Number); return new Date(a, m - 1, j); };
    const ecrire = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    function ajouterMois(date, mois) {
      const cible = new Date(date.getFullYear(), date.getMonth() + mois, 1);
      const fin = new Date(cible.getFullYear(), cible.getMonth() + 1, 0).getDate();
      return new Date(cible.getFullYear(), cible.getMonth(), Math.min(date.getDate(), fin));
    }

    const jours = (d) => d ? Math.ceil((lire(d) - debutJour()) / 86400000) : null;
    const abonnementValide = (p) => !!p.abonnement_expire_le && lire(p.abonnement_expire_le) >= debutJour();
    function abonnement(d) {
      if (!d) return el('span', { class: 'b wa' }, 'Aucun');
      const j = jours(d), txt = lire(d).toLocaleDateString('fr-FR');
      return el('span', { class: 'b ' + (j < 0 ? 'er' : j <= 30 ? 'wa' : 'ok') }, txt);
    }

    function badgeStatut(p) {
      if (p.statut === 'en_attente') return el('span', { class: 'b wa' }, 'En attente');
      return el('span', { class: 'b ' + (p.statut === 'actif' ? 'ok' : 'er') }, p.statut ?? '—');
    }

    async function modifier(id, patch) {
      msg.className = 'msg';
      msg.textContent = '';
      const { data, error } = await appeler(sb.from('pharmacies').update(patch).eq('id', id).select('id'));
      if (error) {
        msg.textContent = traduireErreurBase(error, 'Modification');
        msg.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        return;
      }
      if (!data || data.length === 0) {
        msg.textContent = 'Aucune ligne modifiée : droits insuffisants ou règle de la base.';
        return;
      }
      await charger();   // le journal d'audit est rempli par la base, pas par ce code
    }

    function tenterRendreVisible(p, analyse) {
      msg.className = 'msg';
      msg.textContent = '';
      if (!p.position_validee_le) {
        msg.textContent = `Impossible de rendre « ${p.nom ?? 'cette pharmacie'} » visible : sa position n’a pas encore été validée sur la carte par la pharmacie.`;
        msg.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        return;
      }
      if (p.ville_id == null || (analyse.villeRattachee && analyse.villeRattachee.actif === false)) {
        msg.textContent = `Impossible de rendre « ${p.nom ?? 'cette pharmacie'} » visible : sa position ne correspond à aucune ville active couverte.`;
        msg.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        return;
      }
      modifier(p.id, { visible: true });
    }

    async function supprimerFiche(p) {
      msg.className = 'msg';
      msg.textContent = '';
      const { data, error } = await appeler(sb.from('pharmacies').delete().eq('id', p.id).select('id'));
      if (error) {
        if (error.code === '23503') {
          msg.textContent = 'Cette fiche est encore référencée ailleurs (horaires, gardes ou fermetures à retirer d\'abord)';
        } else {
          msg.textContent = traduireErreurBase(error, 'Suppression');
        }
        return;
      }
      if (!data || data.length === 0) {
        msg.textContent = 'Aucune ligne supprimée : droits insuffisants ou règle de la base';
        return;
      }
      await charger();
      msg.className = 'msg neutre';
      msg.textContent = 'Fiche supprimée. Le compte de connexion associé existe toujours : supprime-le dans Supabase (Authentication, Users) si c\'est un faux compte.';
    }

    function champ(libelle, valeur) {
      return el('p', { class: 'info' }, el('strong', {}, libelle), ' : ' + (valeur ?? '—'));
    }

    function formulaireValidation(p, fiche) {
      const analyse = analyserPositionPharmacie(fiche, villesParId);
      const peutRendreVisible = analyse.validee
        && !analyse.coordsManquantes
        && fiche.ville_id != null
        && (!analyse.villeRattachee || analyse.villeRattachee.actif !== false);

      const duree = el('select', { required: '' },
        el('option', { value: '' }, 'Choisir une durée'),
        ...[1, 3, 6, 12].map((m) => el('option', { value: String(m) }, `${m} mois`)));

      const blocAlertes = analyse.alertes.length
        ? el('div', { class: 'alertes-position' },
            ...analyse.alertes.map((a) => el('div', { class: `alerte-position ${a.niveau}` }, a.texte)))
        : null;

      return el('form', { class: 'form', onsubmit: (e) => {
        e.preventDefault();
        if (!duree.reportValidity()) return;
        const expire = ecrire(ajouterMois(debutJour(), Number(duree.value)));
        modifier(p.id, { statut: 'actif', visible: peutRendreVisible, abonnement_expire_le: expire });
      } },
      champ('Nom', fiche.nom),
      champ('Ville rattachée', analyse.villeRattachee?.nom ?? 'Aucune ville rattachée'),
      champ('Ville (texte saisi)', fiche.ville),
      champ('Téléphone', fiche.telephone),
      champ('Latitude', fiche.latitude != null ? coordonnee(fiche.latitude) : '—'),
      champ('Longitude', fiche.longitude != null ? coordonnee(fiche.longitude) : '—'),
      champ('Emplacement', fiche.emplacement),
      el('p', { class: 'info' },
        el('strong', {}, 'Position'),
        ' : ',
        analyse.validee
          ? el('span', { class: 'b ok' }, `Validée le ${new Date(fiche.position_validee_le).toLocaleDateString('fr-FR')} (${libellePositionSource(fiche.position_source)})`)
          : el('span', { class: 'b wa' }, 'Position non validée')),
      blocAlertes,
      !peutRendreVisible
        ? el('p', { class: 'alerte-position wa' },
            'Position non validée ou hors ville active : la pharmacie sera activée mais restera masquée tant qu’elle n’aura pas validé sa position sur la carte.')
        : null,
      el('label', {}, 'Durée d\'abonnement', duree),
      el('button', { class: 'btn pri', type: 'submit' },
        peutRendreVisible ? 'Confirmer la validation' : 'Activer (sans rendre visible)'));
    }

    function lignePharmacie(p) {
      const analyse = analyserPositionPharmacie(p, villesParId);
      const supprimable = (p.statut === 'en_attente' || p.statut === 'suspendu') && !p.visible;
      const panneaux = [];

      function basculer(panneau) {
        for (const autre of panneaux) if (autre !== panneau) autre.hidden = true;
        panneau.hidden = !panneau.hidden;
        return !panneau.hidden;
      }

      let ouvrirValidation = null;
      if (p.statut === 'en_attente') {
        const cellule = el('td', { colspan: '7' });
        const panneau = el('tr', { class: 'det', hidden: '' }, cellule);
        let charge = false;
        ouvrirValidation = async () => {
          const ouvert = basculer(panneau);
          if (!ouvert || charge) return;
          charge = true;
          cellule.replaceChildren(el('p', { class: 'info' }, 'Chargement…'));
          const { data, error } = await appeler(sb.from('pharmacies')
            .select('nom, ville, ville_id, telephone, latitude, longitude, emplacement, position_source, position_validee_le')
            .eq('id', p.id).limit(1));
          if (error) {
            charge = false;
            cellule.replaceChildren(el('p', { class: 'info' }, traduireErreurBase(error, 'Lecture')));
            return;
          }
          const fiche = data?.[0];
          if (!fiche) {
            charge = false;
            cellule.replaceChildren(el('p', { class: 'info' }, 'Fiche introuvable.'));
            return;
          }
          cellule.replaceChildren(formulaireValidation(p, fiche));
        };
        panneaux.push(panneau);
      }

      let ouvrirSuppression = null;
      if (supprimable) {
        const cellule = el('td', { colspan: '7' });
        const zone = el('div');
        const panneau = el('tr', { class: 'det', hidden: '' }, cellule);
        cellule.append(
          champ('Nom', p.nom),
          champ('Ville rattachée', analyse.villeRattachee?.nom ?? p.ville),
          champ('Téléphone', p.telephone),
          champ('Statut', p.statut === 'en_attente' ? 'En attente' : p.statut),
          champ('Date de création', p.created_at ? new Date(p.created_at).toLocaleDateString('fr-FR') : '—'),
          zone);

        async function verifierLiens() {
          zone.replaceChildren(el('p', { class: 'info' }, 'Vérification des données liées…'));
          const [offres, consultations] = await Promise.all([
            Promise.resolve(sb.from('offres').select('id', { count: 'exact', head: true }).eq('id_pharmacie', p.id))
              .catch((e) => ({ error: { message: e?.message ?? String(e) } })),
            Promise.resolve(sb.from('consultations').select('id', { count: 'exact', head: true }).eq('id_pharmacie', p.id))
              .catch((e) => ({ error: { message: e?.message ?? String(e) } })),
          ]);
          if (offres.error || consultations.error) {
            const details = [offres.error, consultations.error].filter(Boolean)
              .map((e) => e.message).join(' · ');
            zone.replaceChildren(el('p', { class: 'info' }, 'Vérification impossible : ' + details));
            return;
          }
          const nbOffres = offres.count ?? 0;
          const nbConsultations = consultations.count ?? 0;
          const compteurs = [
            el('p', { class: 'info' }, `Offres liées : ${nbOffres}`),
            el('p', { class: 'info' }, `Consultations liées : ${nbConsultations}`),
          ];
          if (nbOffres > 0 || nbConsultations > 0) {
            zone.replaceChildren(...compteurs,
              el('p', { class: 'msg' }, 'Suppression impossible : cette fiche a des offres ou des consultations liées'));
            return;
          }
          const nomAttendu = String(p.nom ?? '').trim();
          const saisie = el('input', {
            'aria-label': 'Nom exact de la pharmacie',
            autocomplete: 'off',
            placeholder: nomAttendu,
          });
          const bouton = el('button', { class: 'btn er', type: 'submit', disabled: '' }, 'Supprimer définitivement');
          saisie.addEventListener('input', () => {
            bouton.disabled = !nomAttendu || saisie.value.trim() !== nomAttendu;
          });
          zone.replaceChildren(...compteurs,
            el('form', { class: 'form', onsubmit: (e) => {
              e.preventDefault();
              if (bouton.disabled) return;
              bouton.disabled = true;
              supprimerFiche(p);
            } },
            el('label', {}, 'Tape le nom exact de la pharmacie pour confirmer', saisie),
            bouton));
          saisie.focus();
        }

        let enVerification = false;
        ouvrirSuppression = async () => {
          const ouvert = basculer(panneau);
          if (ouvert && !enVerification) {
            enVerification = true;
            try { await verifierLiens(); }
            finally { enVerification = false; }
          }
        };
        panneaux.push(panneau);
      }

      function boutonConfirmation(libelle, libelleConfirmation, action, classe = 'btn') {
        let arme = false;
        let timer = null;
        const btn = el('button', {
          class: classe,
          type: 'button',
          onclick: () => {
            if (!arme) {
              arme = true;
              btn.textContent = libelleConfirmation;
              btn.className = 'btn er';
              timer = setTimeout(() => {
                arme = false;
                btn.textContent = libelle;
                btn.className = classe;
              }, 4000);
              return;
            }
            clearTimeout(timer);
            arme = false;
            action();
          },
        }, libelle);
        return btn;
      }

      const boutons = [
        el('button', {
          class: 'btn',
          type: 'button',
          onclick: () => aller('Fiche pharmacie', { pharmacieId: p.id, retour: 'Pharmacies' }),
        }, 'Fiche complète'),
      ];
      if (p.statut === 'en_attente') {
        boutons.push(
          el('button', { class: 'btn', onclick: ouvrirValidation }, 'Valider'),
          boutonConfirmation('Refuser', 'Confirmer le refus ?', () => modifier(p.id, { statut: 'suspendu', visible: false })));
      } else {
        const blocageVisibilite = !p.visible && (
          !p.position_validee_le
          || p.ville_id == null
          || (analyse.villeRattachee && analyse.villeRattachee.actif === false)
        );
        boutons.push(
          p.statut === 'actif' && !p.visible && !abonnementValide(p)
            ? el('button', { class: 'lien', onclick: () => aller('Abonnements') }, 'Définir l\'abonnement')
            : p.visible
              ? el('button', { class: 'btn', onclick: () => modifier(p.id, { visible: false }) }, 'Masquer')
              : el('button', {
                  class: blocageVisibilite ? 'btn bloquee' : 'btn',
                  title: blocageVisibilite ? 'Position non validée ou hors ville couverte' : null,
                  onclick: () => tenterRendreVisible(p, analyse),
                }, 'Rendre visible'),
          p.statut === 'actif'
            ? boutonConfirmation('Suspendre', 'Confirmer la suspension ?', () => modifier(p.id, { statut: 'suspendu', visible: false }))
            : el('button', { class: 'btn', onclick: () => modifier(p.id, { statut: 'actif' }) }, 'Réactiver'));
      }
      if (supprimable) {
        boutons.push(el('button', { class: 'btn er', onclick: ouvrirSuppression }, 'Supprimer'));
      }

      const badgesPosition = [];
      if (analyse.validee) {
        badgesPosition.push(el('span', {
          class: 'b ok',
          title: `Validée le ${new Date(p.position_validee_le).toLocaleString('fr-FR')} (${libellePositionSource(p.position_source)})`,
        }, 'Validée'));
      } else {
        badgesPosition.push(el('span', { class: 'b wa' }, 'Position non validée'));
      }
      for (const alerte of analyse.alertes) {
        badgesPosition.push(el('span', { class: `b ${alerte.niveau}` }, alerte.texte));
      }

      const villeCellule = analyse.villeRattachee
        ? analyse.villeRattachee.nom
        : (p.ville ? `${p.ville} (non rattachée)` : '—');

      const ligne = el('tr', {},
        el('td', {}, p.nom ?? '—'),
        el('td', {}, villeCellule),
        el('td', {}, el('div', { class: 'badges-col' }, ...badgesPosition)),
        el('td', {}, badgeStatut(p)),
        el('td', {}, p.visible ? 'Oui' : 'Non'),
        el('td', {}, abonnement(p.abonnement_expire_le)),
        el('td', {}, el('div', { class: 'acts action-group' }, ...boutons)));

      return [ligne, ...panneaux];
    }

    function draw() {
      const q = search.value.trim().toLowerCase();
      const fp = filtrePosition.value;
      const lignes = rows.filter((p) => {
        if (statut.value && p.statut !== statut.value) return false;
        const analyse = analyserPositionPharmacie(p, villesParId);
        if (fp === 'non_validee' && analyse.validee) return false;
        if (fp === 'validee' && !analyse.validee) return false;
        if (fp === 'suspecte' && analyse.alertes.length === 0) return false;
        const texteRecherche = `${p.nom ?? ''} ${p.ville ?? ''} ${analyse.villeRattachee?.nom ?? ''}`.toLowerCase();
        return !q || texteRecherche.includes(q);
      });
      tbody.replaceChildren(...lignes.flatMap(lignePharmacie));
    }

    async function charger() {
      const [resPharmacies, resVilles] = await Promise.all([
        appeler(sb.from('pharmacies')
          .select('id, nom, ville, ville_id, latitude, longitude, position_source, position_validee_le, telephone, statut, visible, abonnement_expire_le, created_at')
          .order('nom')),
        appeler(sb.from('villes')
          .select('id, nom, slug, latitude, longitude, rayon_km, actif')),
      ]);
      if (resPharmacies.error) {
        msg.className = 'msg';
        msg.textContent = traduireErreurBase(resPharmacies.error, 'Lecture');
        return;
      }
      if (resVilles.error) {
        villesParId = null;
        msg.className = 'msg';
        msg.textContent = traduireErreurBase(resVilles.error, 'Lecture des villes');
      } else {
        villesParId = new Map((resVilles.data ?? []).map((v) => [Number(v.id), v]));
      }
      rows = resPharmacies.data ?? [];
      draw();
    }

    content.replaceChildren(
      el('div', { class: 'top toolbar' }, el('h1', {}, 'Pharmacies')),
      el('div', { class: 'bar filter-bar' },
        el('label', {}, 'Recherche', search),
        el('label', {}, 'Statut', statut),
        el('label', {}, 'Position', filtrePosition)),
      msg,
      el('section', { class: 'card sc' }, el('table', {},
        el('thead', {}, el('tr', {}, ...['Nom', 'Ville', 'Position', 'Statut', 'Visible', 'Abonnement expire le', 'Actions'].map((h) => el('th', {}, h)))),
        tbody)));
    charger();
  }

  // ---------- Écran Villes ----------
  function vueVilles(content, aller) {
    let villes = [];
    let nbPharmaciesParVille = new Map();
    let nbSansVille = 0;
    let editionId = null;
    let operationEnCours = false;

    const msg = el('p', { class: 'msg', role: 'alert' });
    const infoOrphelines = el('p', { class: 'info' });
    const recherche = el('input', { placeholder: 'Nom ou slug', oninput: draw });
    const filtreActif = el('select', { onchange: draw },
      el('option', { value: '' }, 'Toutes'),
      el('option', { value: 'actif' }, 'Actives'),
      el('option', { value: 'inactif' }, 'Désactivées'));
    const tbody = el('tbody');

    function validerSaisieVille({ nom, latitudeStr, longitudeStr, rayonStr, actif, saufId = null }) {
      const nomPropre = String(nom ?? '').trim();
      if (!nomPropre) return { ok: false, erreur: 'Le nom de la ville est obligatoire.' };

      const slug = genererSlugVille(nomPropre);
      if (!slug) {
        return { ok: false, erreur: 'Le nom de la ville doit contenir au moins une lettre ou un chiffre.' };
      }

      const nomNorm = normaliserTexteVille(nomPropre);
      const doublon = villes.find((v) => v.id !== saufId
        && (normaliserTexteVille(v.nom) === nomNorm || String(v.slug ?? '').toLowerCase() === slug));
      if (doublon) {
        return { ok: false, erreur: `Une ville portant ce nom ou le slug « ${slug} » existe déjà.` };
      }

      const latitude = parseNombreDecimal(latitudeStr);
      if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
        return { ok: false, erreur: 'La latitude doit être comprise entre -90 et 90.' };
      }

      const longitude = parseNombreDecimal(longitudeStr);
      if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        return { ok: false, erreur: 'La longitude doit être comprise entre -180 et 180.' };
      }

      if (latitude === 0 && longitude === 0) {
        return { ok: false, erreur: 'Les coordonnées (0, 0) ne sont pas valides.' };
      }

      const rayonKm = parseNombreDecimal(rayonStr);
      if (!Number.isFinite(rayonKm) || rayonKm < 1 || rayonKm > 100) {
        return { ok: false, erreur: 'Le rayon doit être compris entre 1 et 100 km.' };
      }

      return {
        ok: true,
        valeur: {
          nom: nomPropre,
          slug,
          latitude,
          longitude,
          rayon_km: rayonKm,
          actif: Boolean(actif),
        },
      };
    }

    async function recalculerRattachements(libelleAction) {
      const { data, error } = await appeler(sb.rpc('recalculer_villes_pharmacies'));
      await charger();
      if (error) {
        msg.className = 'msg';
        msg.textContent = `${libelleAction}, mais le recalcul des pharmacies a échoué : ${traduireErreurBase(error, 'Recalcul')}`;
        return;
      }
      const nb = Number(data ?? 0);
      msg.className = 'msg ok';
      msg.textContent = `${libelleAction} — ${nb} pharmacie(s) rattachée(s) mise(s) à jour.`;
    }

    function confirmerDesactivation(v) {
      const nb = nbPharmaciesParVille.get(Number(v.id)) ?? 0;
      if (nb > 0) {
        return window.confirm(
          `Attention : ${nb} pharmacie(s) sont actuellement rattachée(s) à « ${v.nom} ».\n\n`
          + `Si vous désactivez cette ville, ces pharmacies seront détachées après le recalcul et n’apparaîtront plus dans les recherches de cette ville.\n\n`
          + 'Confirmer la désactivation ?',
        );
      }
      return window.confirm(`Désactiver la ville « ${v.nom} » ?`);
    }

    // Formulaire d'ajout d'une nouvelle ville
    const ajoutNom = el('input', { placeholder: 'Ex. Dschang', required: '' });
    const ajoutSlugApercu = el('span', { class: 'slug-apercu' }, 'Slug généré : —');
    const ajoutLat = el('input', { type: 'text', inputmode: 'decimal', placeholder: 'Ex. 5.4439', required: '' });
    const ajoutLng = el('input', { type: 'text', inputmode: 'decimal', placeholder: 'Ex. 10.0533', required: '' });
    const ajoutRayon = el('input', { type: 'text', inputmode: 'decimal', value: '12', placeholder: '1 à 100', required: '' });
    const ajoutActif = el('input', { type: 'checkbox', checked: '' });
    const btnAjouter = el('button', { class: 'btn pri', type: 'submit' }, 'Ajouter la ville');

    ajoutNom.addEventListener('input', () => {
      const s = genererSlugVille(ajoutNom.value);
      ajoutSlugApercu.textContent = `Slug généré : ${s || '—'}`;
    });

    async function soumettreAjout(e) {
      e.preventDefault();
      if (operationEnCours) return;
      msg.className = 'msg';
      msg.textContent = '';

      const check = validerSaisieVille({
        nom: ajoutNom.value,
        latitudeStr: ajoutLat.value,
        longitudeStr: ajoutLng.value,
        rayonStr: ajoutRayon.value,
        actif: ajoutActif.checked,
      });
      if (!check.ok) {
        msg.textContent = check.erreur;
        return;
      }

      operationEnCours = true;
      btnAjouter.disabled = true;
      try {
        const { data, error } = await appeler(sb.from('villes')
          .insert(check.valeur)
          .select('id, nom'));
        if (error) {
          msg.textContent = traduireErreurBase(error, 'Ajout');
          return;
        }
        if (!data || data.length === 0) {
          msg.textContent = 'Aucune ville ajoutée : droits insuffisants ou règle de la base.';
          return;
        }
        ajoutNom.value = '';
        ajoutSlugApercu.textContent = 'Slug généré : —';
        ajoutLat.value = '';
        ajoutLng.value = '';
        ajoutRayon.value = '12';
        ajoutActif.checked = true;
        await recalculerRattachements(`Ville « ${check.valeur.nom} » ajoutée`);
      } finally {
        operationEnCours = false;
        btnAjouter.disabled = false;
      }
    }

    async function basculerActif(v) {
      if (operationEnCours) return;
      const cibleActif = !v.actif;
      if (!cibleActif && !confirmerDesactivation(v)) return;

      msg.className = 'msg';
      msg.textContent = '';
      operationEnCours = true;
      try {
        const { data, error } = await appeler(sb.from('villes')
          .update({ actif: cibleActif })
          .eq('id', v.id)
          .select('id'));
        if (error) {
          msg.textContent = traduireErreurBase(error, cibleActif ? 'Réactivation' : 'Désactivation');
          return;
        }
        if (!data || data.length === 0) {
          msg.textContent = 'Aucune ligne modifiée : droits insuffisants ou règle de la base.';
          return;
        }
        await recalculerRattachements(
          cibleActif ? `Ville « ${v.nom} » réactivée` : `Ville « ${v.nom} » désactivée`,
        );
      } finally {
        operationEnCours = false;
      }
    }

    function formulaireEdition(v) {
      const champNom = el('input', { value: v.nom ?? '', required: '' });
      const apercuSlug = el('span', { class: 'slug-apercu' }, `Slug généré : ${v.slug ?? genererSlugVille(v.nom)}`);
      const champLat = el('input', { type: 'text', inputmode: 'decimal', value: v.latitude != null ? String(v.latitude) : '', required: '' });
      const champLng = el('input', { type: 'text', inputmode: 'decimal', value: v.longitude != null ? String(v.longitude) : '', required: '' });
      const champRayon = el('input', { type: 'text', inputmode: 'decimal', value: v.rayon_km != null ? String(v.rayon_km) : '12', required: '' });
      const champActif = el('input', { type: 'checkbox', checked: v.actif ? '' : null });
      const btnEnregistrer = el('button', { class: 'btn pri', type: 'submit' }, 'Enregistrer');

      champNom.addEventListener('input', () => {
        const s = genererSlugVille(champNom.value);
        apercuSlug.textContent = `Slug généré : ${s || '—'}`;
      });

      return el('form', {
        class: 'form',
        onsubmit: async (e) => {
          e.preventDefault();
          if (operationEnCours) return;
          msg.className = 'msg';
          msg.textContent = '';

          const check = validerSaisieVille({
            nom: champNom.value,
            latitudeStr: champLat.value,
            longitudeStr: champLng.value,
            rayonStr: champRayon.value,
            actif: champActif.checked,
            saufId: v.id,
          });
          if (!check.ok) {
            msg.textContent = check.erreur;
            return;
          }

          if (v.actif && !check.valeur.actif && !confirmerDesactivation(v)) return;

          const doitRecalculer = Number(v.latitude) !== check.valeur.latitude
            || Number(v.longitude) !== check.valeur.longitude
            || Number(v.rayon_km) !== check.valeur.rayon_km
            || Boolean(v.actif) !== check.valeur.actif;

          operationEnCours = true;
          btnEnregistrer.disabled = true;
          try {
            const { data, error } = await appeler(sb.from('villes')
              .update(check.valeur)
              .eq('id', v.id)
              .select('id'));
            if (error) {
              msg.textContent = traduireErreurBase(error, 'Modification');
              return;
            }
            if (!data || data.length === 0) {
              msg.textContent = 'Aucune ligne modifiée : droits insuffisants ou règle de la base.';
              return;
            }
            editionId = null;
            if (doitRecalculer) {
              await recalculerRattachements(`Ville « ${check.valeur.nom} » modifiée`);
            } else {
              await charger();
              msg.className = 'msg ok';
              msg.textContent = `Ville « ${check.valeur.nom} » modifiée.`;
            }
          } finally {
            operationEnCours = false;
            btnEnregistrer.disabled = false;
          }
        },
      },
      el('div', { class: 'form-grid' },
        el('label', {}, 'Nom', champNom, apercuSlug),
        el('label', {}, 'Latitude (-90 à 90)', champLat),
        el('label', {}, 'Longitude (-180 à 180)', champLng),
        el('label', {}, 'Rayon (1 à 100 km)', champRayon)),
      el('div', { class: 'bar' },
        el('label', { class: 'case' }, champActif, 'Ville active'),
        btnEnregistrer,
        el('button', {
          class: 'btn',
          type: 'button',
          onclick: () => { editionId = null; msg.textContent = ''; draw(); },
        }, 'Annuler')));
    }

    function lignesVille(v) {
      const nb = nbPharmaciesParVille.get(Number(v.id)) ?? 0;
      const enEdition = editionId === v.id;

      const ligne = el('tr', {},
        el('td', {}, el('strong', {}, v.nom ?? '—')),
        el('td', {}, el('span', { class: 'slug-apercu' }, v.slug ?? '—')),
        el('td', {}, `${coordonnee(v.latitude)}, ${coordonnee(v.longitude)}`),
        el('td', {}, `${decimal(v.rayon_km)} km`),
        el('td', {}, el('span', { class: v.actif ? 'b ok' : 'b wa' }, v.actif ? 'Active' : 'Désactivée')),
        el('td', {}, nombre(nb)),
        el('td', {}, el('div', { class: 'acts action-group' },
          el('button', {
            class: 'btn',
            type: 'button',
            onclick: () => {
              editionId = enEdition ? null : v.id;
              msg.textContent = '';
              draw();
            },
          }, enEdition ? 'Fermer' : 'Modifier'),
          el('button', {
            class: v.actif ? 'btn er' : 'btn pri',
            type: 'button',
            onclick: () => basculerActif(v),
          }, v.actif ? 'Désactiver' : 'Réactiver'))));

      if (!enEdition) return [ligne];
      const panneau = el('tr', { class: 'det' }, el('td', { colspan: '7' }, formulaireEdition(v)));
      return [ligne, panneau];
    }

    function draw() {
      const q = normaliserTexteVille(recherche.value);
      const etat = filtreActif.value;
      const filtrees = villes.filter((v) => {
        if (etat === 'actif' && !v.actif) return false;
        if (etat === 'inactif' && v.actif) return false;
        if (!q) return true;
        return normaliserTexteVille(`${v.nom ?? ''} ${v.slug ?? ''}`).includes(q);
      });
      if (!filtrees.length) {
        tbody.replaceChildren(el('tr', {},
          el('td', { colspan: '7' }, el('p', { class: 'info' }, 'Aucune ville ne correspond aux filtres.'))));
        return;
      }
      tbody.replaceChildren(...filtrees.flatMap(lignesVille));
    }

    async function charger() {
      const [resVilles, resPharmacies] = await Promise.all([
        appeler(sb.from('villes')
          .select('id, nom, slug, latitude, longitude, rayon_km, actif, cree_le')
          .order('nom')),
        appeler(sb.from('pharmacies')
          .select('id, ville_id')),
      ]);

      if (resVilles.error) {
        msg.className = 'msg';
        msg.textContent = traduireErreurBase(resVilles.error, 'Lecture des villes');
        return;
      }

      villes = resVilles.data ?? [];
      const comptes = new Map();
      let orphelines = 0;
      for (const p of resPharmacies.data ?? []) {
        if (p.ville_id == null) {
          orphelines++;
        } else {
          const cle = Number(p.ville_id);
          comptes.set(cle, (comptes.get(cle) ?? 0) + 1);
        }
      }
      nbPharmaciesParVille = comptes;
      nbSansVille = orphelines;

      if (resPharmacies.error) {
        infoOrphelines.replaceChildren(
          `Impossible de compter les pharmacies rattachées : ${resPharmacies.error.message}`,
        );
      } else if (nbSansVille > 0) {
        infoOrphelines.replaceChildren(
          `${nombre(nbSansVille)} pharmacie(s) sans ville active rattachée. `,
          el('button', {
            class: 'lien',
            type: 'button',
            onclick: () => aller('Pharmacies'),
          }, 'Voir les pharmacies'),
        );
      } else {
        infoOrphelines.textContent = 'Toutes les pharmacies existantes sont rattachées à une ville.';
      }
      draw();
    }

    const carteAjout = el('section', { class: 'card' },
      el('h2', {}, 'Ajouter une ville'),
      el('form', { class: 'form', onsubmit: soumettreAjout },
        el('div', { class: 'form-grid' },
          el('label', {}, 'Nom', ajoutNom, ajoutSlugApercu),
          el('label', {}, 'Latitude (-90 à 90)', ajoutLat),
          el('label', {}, 'Longitude (-180 à 180)', ajoutLng),
          el('label', {}, 'Rayon (1 à 100 km)', ajoutRayon)),
        el('div', { class: 'bar' },
          el('label', { class: 'case' }, ajoutActif, 'Ville active'),
          btnAjouter)));

    content.replaceChildren(
      el('div', { class: 'top toolbar' },
        el('h1', {}, 'Villes'),
        el('div', { class: 'action-group' },
          el('button', {
            class: 'btn',
            type: 'button',
            onclick: async () => {
              if (operationEnCours) return;
              operationEnCours = true;
              try { await recalculerRattachements('Recalcul terminé'); }
              finally { operationEnCours = false; }
            },
          }, 'Recalculer les rattachements'),
          el('button', { class: 'btn', type: 'button', onclick: charger }, 'Actualiser'))),
      msg,
      carteAjout,
      el('div', { class: 'bar filter-bar' },
        el('label', {}, 'Recherche', recherche),
        el('label', {}, 'Statut', filtreActif)),
      infoOrphelines,
      el('section', { class: 'card sc' }, el('table', {},
        el('thead', {}, el('tr', {}, ...['Nom', 'Slug', 'Centre (lat, lng)', 'Rayon', 'Statut', 'Pharmacies rattachées', 'Actions'].map((h) => el('th', {}, h)))),
        tbody)));
    charger();
  }

  // ---------- Écran Médicaments ----------
  function vueMedicaments(content) {
    let rows = [];
    let edition = null;
    const msg = el('p', { class: 'msg' });
    const recherche = el('input', { placeholder: 'Rechercher un nom', oninput: draw });
    const nouveau = el('input', { placeholder: 'Nom à ajouter' });
    const tbody = el('tbody');
    const doublonsBox = el('div');

    // Minuscules, sans accents, espaces superflus retirés : sert au doublon et à la recherche.
    const normaliser = (s) => (s ?? '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().trim().replace(/\s+/g, ' ');

    const existeDeja = (nom, saufId = null) => {
      const n = normaliser(nom);
      return rows.some((m) => m.id !== saufId && normaliser(m.nom) === n);
    };

    function groupesDoublons() {
      const groupes = new Map();
      for (const m of rows) {
        const n = normaliser(m.nom);
        if (!n) continue;
        if (!groupes.has(n)) groupes.set(n, []);
        groupes.get(n).push(m);
      }
      return [...groupes.values()].filter((g) => g.length > 1);
    }

    async function ajouter() {
      msg.textContent = '';
      const nom = nouveau.value.trim();
      if (!nom) { msg.textContent = 'Le nom ne peut pas être vide.'; return; }
      if (existeDeja(nom)) { msg.textContent = 'Un médicament porte déjà ce nom.'; return; }
      const { error } = await sb.from('medicaments').insert({ nom });
      if (error) { msg.textContent = 'Ajout refusé : ' + error.message; return; }
      nouveau.value = '';
      await charger();
    }

    async function renommer(p, valeur) {
      msg.textContent = '';
      const nom = valeur.trim();
      if (!nom) { msg.textContent = 'Le nom ne peut pas être vide.'; return; }
      if (existeDeja(nom, p.id)) { msg.textContent = 'Un médicament porte déjà ce nom.'; return; }
      const { data, error } = await sb.from('medicaments').update({ nom }).eq('id', p.id).select('id');
      if (error) { msg.textContent = 'Renommage refusé : ' + error.message; return; }
      if (!data || data.length === 0) {
        msg.textContent = 'Aucune ligne modifiée : droits insuffisants ou règle de la base.';
        return;
      }
      edition = null;
      await charger();
    }

    async function supprimer(p) {
      msg.textContent = '';
      const { error } = await sb.from('medicaments').delete().eq('id', p.id);
      if (error) {
        msg.textContent = error.code === '23503'
          ? 'Ce médicament est utilisé par des offres ou des consultations et ne peut pas être supprimé.'
          : 'Suppression refusée : ' + error.message;
        return;
      }
      if (edition === p.id) edition = null;
      await charger();
    }

    function ligne(p) {
      const enEdition = edition === p.id;
      const nomCell = el('td');
      const actions = el('div', { class: 'acts' });
      if (enEdition) {
        const champ = el('input', { value: p.nom ?? '', 'aria-label': `Nouveau nom pour ${p.nom ?? 'ce médicament'}` });
        nomCell.append(champ);
        actions.append(
          el('button', { class: 'btn pri', onclick: () => renommer(p, champ.value) }, 'Enregistrer'),
          el('button', { class: 'btn', onclick: () => { edition = null; msg.textContent = ''; draw(); } }, 'Annuler'));
      } else {
        nomCell.append(p.nom ?? '—');
        actions.append(
          el('button', { class: 'btn', onclick: () => { edition = p.id; msg.textContent = ''; draw(); } }, 'Renommer'),
          el('button', { class: 'btn', onclick: () => supprimer(p) }, 'Supprimer'));
      }
      return el('tr', {}, nomCell, el('td', {}, String(p.nb_offres ?? 0)), el('td', {}, actions));
    }

    function draw() {
      const q = normaliser(recherche.value);
      const lignes = rows.filter((m) => !q || normaliser(m.nom).includes(q));
      tbody.replaceChildren(...lignes.map(ligne));

      const groupes = groupesDoublons();
      doublonsBox.replaceChildren(groupes.length
        ? el('ul', {}, ...groupes.map((g) => el('li', {}, g.map((m) => m.nom).join(' · '))))
        : el('p', { class: 'info' }, 'Aucun doublon détecté.'));
    }

    async function charger() {
      msg.textContent = '';
      const { data, error } = await sb.from('medicaments').select('id, nom, offres(count)');
      if (error) { msg.textContent = 'Lecture refusée : ' + error.message; return; }
      rows = data.map((m) => ({
        id: m.id,
        nom: m.nom,
        nb_offres: Number(m.offres?.[0]?.count ?? 0),
      })).sort((a, b) => (a.nom ?? '').localeCompare(b.nom ?? '', 'fr', { sensitivity: 'base' }));
      draw();
    }

    content.replaceChildren(
      el('div', { class: 'top' }, el('h1', {}, 'Médicaments')),
      el('div', { class: 'bar' },
        el('label', {}, 'Recherche', recherche),
        el('label', {}, 'Nouveau médicament', nouveau),
        el('button', { class: 'btn pri', onclick: ajouter }, 'Ajouter')),
      msg,
      el('section', { class: 'card sc' }, el('table', {},
        el('thead', {}, el('tr', {}, ...['Nom', 'Offres', 'Actions'].map((h) => el('th', {}, h)))),
        tbody)),
      el('section', { class: 'card' }, el('h2', {}, 'Doublons possibles'), doublonsBox));
    charger();
  }

  // ---------- Écran Abonnements ----------
  function vueAbonnements(content) {
    let rows = [];
    const msg = el('p', { class: 'msg' });
    const filtre = el('select', { onchange: draw },
      el('option', { value: 'tous' }, 'Tous'),
      el('option', { value: 'expire' }, 'Expirés'),
      el('option', { value: 'proche' }, 'Expirent sous 30 jours'),
      el('option', { value: 'aucun' }, 'Sans abonnement'));
    const compteurs = el('div', { class: 'acts' });
    const tbody = el('tbody');

    // Dates manipulées à minuit heure locale : une date seule ne subit aucun décalage de fuseau.
    const debutJour = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
    const lire = (iso) => { const [a, m, j] = iso.split('-').map(Number); return new Date(a, m - 1, j); };
    const ecrire = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const joursRestants = (iso) => Math.round((lire(iso) - debutJour()) / 86400000);

    const etat = (p) => {
      if (!p.abonnement_expire_le) return 'aucun';
      const j = joursRestants(p.abonnement_expire_le);
      return j < 0 ? 'expire' : j <= 30 ? 'proche' : 'ok';
    };

    function badge(p) {
      if (!p.abonnement_expire_le) return el('span', { class: 'b info' }, 'Aucun abonnement');
      const j = joursRestants(p.abonnement_expire_le);
      return el('span', { class: 'b ' + (j < 0 ? 'er' : j <= 30 ? 'wa' : 'ok') },
        lire(p.abonnement_expire_le).toLocaleDateString('fr-FR'));
    }

    function reste(p) {
      if (!p.abonnement_expire_le) return '—';
      const j = joursRestants(p.abonnement_expire_le);
      if (j > 0) return `${j} j`;
      if (j === 0) return 'Aujourd\'hui';
      return `${-j} j de retard`;
    }

    function baseProlongation(iso) {
      const jour = debutJour();
      if (!iso) return jour;
      const actuelle = lire(iso);
      return actuelle > jour ? actuelle : jour;
    }

    // Évite le débordement de fin de mois : 31 janvier + 1 mois donne le 28 février.
    function ajouterMois(date, mois) {
      const cible = new Date(date.getFullYear(), date.getMonth() + mois, 1);
      const fin = new Date(cible.getFullYear(), cible.getMonth() + 1, 0).getDate();
      return new Date(cible.getFullYear(), cible.getMonth(), Math.min(date.getDate(), fin));
    }

    async function prolonger(p, mois) {
      msg.textContent = '';
      const nouvelle = ecrire(ajouterMois(baseProlongation(p.abonnement_expire_le), mois));
      const { data, error } = await sb.from('pharmacies').update({ abonnement_expire_le: nouvelle }).eq('id', p.id).select('id');
      if (error) { msg.textContent = 'Prolongation refusée : ' + error.message; return; }
      if (!data || data.length === 0) {
        msg.textContent = 'Aucune ligne modifiée : droits insuffisants ou règle de la base.';
        return;
      }
      await charger();
    }

    function action(p) {
      const duree = el('select', { 'aria-label': `Durée de prolongation pour ${p.nom ?? 'cette pharmacie'}` },
        ...[1, 3, 6, 12].map((m) => el('option', { value: String(m) }, `${m} mois`)));
      return el('div', { class: 'acts' }, duree,
        el('button', { class: 'btn', onclick: () => prolonger(p, Number(duree.value)) }, 'Prolonger'));
    }

    function draw() {
      const expires = rows.filter((p) => etat(p) === 'expire').length;
      const proches = rows.filter((p) => etat(p) === 'proche').length;
      compteurs.replaceChildren(
        el('span', { class: 'b er' }, `Expirés : ${expires}`),
        el('span', { class: 'b wa' }, `Sous 30 jours : ${proches}`));

      const lignes = rows.filter((p) => filtre.value === 'tous' || etat(p) === filtre.value);
      tbody.replaceChildren(...lignes.map((p) => el('tr', {},
        el('td', {}, p.nom ?? '—'),
        el('td', {}, p.ville ?? '—'),
        el('td', {}, el('span', { class: 'b ' + (p.statut === 'actif' ? 'ok' : 'er') }, p.statut ?? '—')),
        el('td', {}, badge(p)),
        el('td', {}, reste(p)),
        el('td', {}, action(p)))));
    }

    async function charger() {
      msg.textContent = '';
      const { data, error } = await sb.from('pharmacies')
        .select('id, nom, ville, statut, abonnement_expire_le').order('nom');
      if (error) { msg.textContent = 'Lecture refusée : ' + error.message; return; }
      rows = data.sort((a, b) => {
        const da = a.abonnement_expire_le, db = b.abonnement_expire_le;
        if (!da) return db ? 1 : 0;
        if (!db) return -1;
        return da < db ? -1 : da > db ? 1 : 0;
      });
      draw();
    }

    content.replaceChildren(
      el('div', { class: 'top' }, el('h1', {}, 'Abonnements'), compteurs),
      el('div', { class: 'bar' }, el('label', {}, 'Filtre', filtre)),
      msg,
      el('section', { class: 'card sc' }, el('table', {},
        el('thead', {}, el('tr', {}, ...['Nom', 'Ville', 'Statut', 'Expiration', 'Jours restants', 'Prolonger'].map((h) => el('th', {}, h)))),
        tbody)));
    charger();
  }

  // ---------- Écran Statistiques ----------
  function vueStatistiques(content) {
    const msg = el('div', { class: 'msg' });
    const periode = el('select', { onchange: charger },
      el('option', { value: '7' }, '7 jours'),
      el('option', { value: '30' }, '30 jours'),
      el('option', { value: '90' }, '90 jours'));
    periode.value = '30';
    const quantite = el('select', { onchange: charger },
      el('option', { value: '5' }, '5 barres'),
      el('option', { value: '10' }, '10 barres'),
      el('option', { value: '15' }, '15 barres'));
    quantite.value = '10';
    const zoneRecherches = el('div');
    const zoneConsultations = el('div');
    let demande = 0;

    async function charger() {
      const courante = ++demande;
      detruireGraphiques();
      msg.replaceChildren();
      const jours = Number(periode.value);
      const limite = Number(quantite.value);
      const [comparaison, total, consultations] = await Promise.all([
        appeler(sb.rpc('stats_recherches_comparaison', { jours, limite })),
        appeler(sb.rpc('stats_recherches_total', { jours })),
        appeler(sb.rpc('stats_consultations', { jours, limite })),
      ]);
      if (courante !== demande) return;   // la période a changé pendant le chargement

      const erreurs = [];
      const sousTitre = sousTitrePeriode(jours);

      if (comparaison.error) {
        erreurs.push('Recherches par terme : ' + comparaison.error.message);
        zoneRecherches.replaceChildren();
      } else if (total.error) {
        erreurs.push('Total des recherches : ' + total.error.message);
        zoneRecherches.replaceChildren();
      } else {
        const lignes = (comparaison.data ?? []).map((l) => ({
          nom: l.terme ?? '—',
          total: Number(l.total) || 0,
          precedent: l.total_precedent == null ? null : Number(l.total_precedent),
          variation: l.variation_pct == null ? null : Number(l.variation_pct),
          part: l.part_pct == null ? null : Number(l.part_pct),
        }));
        const ligneTotal = Array.isArray(total.data) ? total.data[0] : total.data;
        const totalPeriode = Number(ligneTotal?.total ?? 0);
        zoneRecherches.replaceChildren(lignes.length
          ? blocBarres({
            titre: 'Quels médicaments sont le plus recherchés ?',
            jours, lignes, total: totalPeriode,
            unite: 'recherches', partLibelle: 'du total',
            enteteNom: 'Terme', axeX: 'Médicament',
            comparaison: true,
          })
          : sectionMessage('Quels médicaments sont le plus recherchés ?', sousTitre, 'Aucune donnée sur cette période'));
      }

      if (consultations.error) {
        erreurs.push('Pharmacies consultées : ' + consultations.error.message);
        zoneConsultations.replaceChildren();
      } else {
        const lignes = (consultations.data ?? []).map((l) => ({
          nom: l.nom ?? '—',
          total: Number(l.total) || 0,
          precedent: null,
          variation: null,
          part: null,
        }));
        const sommeAffichee = lignes.reduce((s, l) => s + l.total, 0);
        for (const l of lignes) l.part = sommeAffichee ? (l.total * 100) / sommeAffichee : null;
        zoneConsultations.replaceChildren(lignes.length
          ? blocBarres({
            titre: 'Quelles pharmacies sont le plus consultées ?',
            jours, lignes, total: sommeAffichee,
            unite: 'consultations', partLibelle: 'des consultations affichées',
            enteteNom: 'Pharmacie', axeX: 'Pharmacie',
            comparaison: false, couleurFixe: COULEURS.vert,
            noteComparaison: `Comparaison indisponible : barres vertes, part calculée sur les ${lignes.length} lignes affichées.`,
          })
          : sectionMessage('Quelles pharmacies sont le plus consultées ?', sousTitre, 'Aucune donnée sur cette période'));
      }

      msg.replaceChildren(...erreurs.map((e) => el('p', {}, e)));
    }

    content.replaceChildren(
      el('div', { class: 'top' }, el('h1', {}, 'Statistiques')),
      el('div', { class: 'bar' },
        el('label', {}, 'Période', periode),
        el('label', {}, 'Barres affichées', quantite)),
      msg,
      zoneRecherches,
      zoneConsultations);
    charger();
  }

  // ---------- Écran Analyses ----------
  function vueAnalyses(content) {
    const msg = el('div', { class: 'msg' });
    const zone = el('div', { id: 'analyse-panneau', class: 'zone-onglet', role: 'tabpanel', tabindex: '-1' });
    const barreOnglets = el('div', { class: 'onglets', role: 'tablist', 'aria-label': 'Sections des analyses' });
    let generation = 0;

    const section = (titreTexte, ...kids) => el('section', { class: 'card' }, el('h2', {}, titreTexte), ...kids);
    const sectionLarge = (titreTexte, ...kids) => el('section', { class: 'card sc' }, el('h2', {}, titreTexte), ...kids);
    const vide = (texte) => el('p', { class: 'info' }, texte);

    function barresExpirations(lignes) {
      const canvas = el('canvas', { role: 'img', 'aria-label': 'Expirations d\'abonnement par mois' });
      const boite = el('div', { class: 'graphique' }, canvas);
      creerGraphique(canvas, {
        type: 'bar',
        data: {
          labels: lignes.map((l) => (l.mois ? etiquetteMois(l.mois) : 'Déjà expirés')),
          datasets: [{
            label: 'Expirations',
            data: lignes.map((l) => Number(l.expirations) || 0),
            backgroundColor: lignes.map((l) => (l.mois ? COULEURS.vert : COULEURS.rouge)),
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { y: { beginAtZero: true, ticks: { precision: 0 } } },
        },
      });
      return boite;
    }

    // ----- Onglet Demande -----
    function ongletDemande() {
      const gen = generation;
      let jeton = 0;
      let termeCourant = '';
      const periode = el('select', { onchange: charger },
        el('option', { value: '7' }, '7 jours'),
        el('option', { value: '30' }, '30 jours'),
        el('option', { value: '90' }, '90 jours'));
      periode.value = '30';
      const pas = el('select', { onchange: charger },
        el('option', { value: 'jour' }, 'Jour'),
        el('option', { value: 'semaine' }, 'Semaine'));
      pas.value = 'jour';
      const quantite = el('select', { onchange: charger },
        el('option', { value: '5' }, '5 barres'),
        el('option', { value: '10' }, '10 barres'),
        el('option', { value: '15' }, '15 barres'));
      quantite.value = '10';
      const champTerme = el('input', {
        placeholder: 'Ex. paracétamol',
        'aria-label': 'Terme à suivre',
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); suivre(); } },
      });
      const zoneRecherches = el('div');
      const zoneTerme = el('div');
      const zoneNonSatisfaite = el('div');
      const titreRecherches = 'Les recherches augmentent-elles ou diminuent-elles ?';
      const titreNonSatisfaite = 'Quels termes sont recherchés sans résultat ?';

      function suivre() {
        termeCourant = champTerme.value.trim();
        charger();
      }

      async function charger() {
        const courante = ++jeton;
        detruireGraphiques();
        const jours = Number(periode.value);
        const pasChoisi = pas.value;
        const evolution = termeCourant
          ? appeler(sb.rpc('stats_terme_evolution', { terme: termeCourant, jours, pas: pasChoisi }))
          : Promise.resolve({ data: null, error: null });
        const [recherches, nonSatisfaite, suivi] = await Promise.all([
          appeler(sb.rpc('stats_recherches_par_periode', { jours, pas: pasChoisi })),
          appeler(sb.rpc('stats_demande_non_satisfaite', { jours, limite: Number(quantite.value), seuil: 3 })),
          evolution,
        ]);
        if (courante !== jeton || gen !== generation) return;

        const erreurs = [];
        const sousTitre = sousTitrePeriode(jours);
        const completer = (donnees) => (pasChoisi === 'semaine'
          ? completerSemaines(donnees, jours, { total: 0 })
          : completerJours(donnees, jours));

        if (recherches.error) {
          erreurs.push('Recherches par période : ' + recherches.error.message);
          zoneRecherches.replaceChildren();
        } else if (!recherches.data?.length) {
          zoneRecherches.replaceChildren(sectionMessage(titreRecherches, sousTitre, 'Aucune donnée sur cette période'));
        } else {
          zoneRecherches.replaceChildren(blocCourbe({
            titre: titreRecherches,
            jours,
            lignes: completer(recherches.data),
            unite: 'recherches',
            libelleSerie: 'Recherches',
            couleur: COULEURS.vert,
            remplissage: 'rgba(15, 110, 86, 0.12)',
            axeX: pasChoisi === 'semaine' ? 'Semaine' : 'Jour',
          }));
        }

        if (!termeCourant) {
          zoneTerme.replaceChildren(sectionMessage('Évolution d\'un terme', null, 'Saisis un terme pour suivre son évolution.'));
        } else if (suivi.error) {
          erreurs.push('Évolution du terme : ' + suivi.error.message);
          zoneTerme.replaceChildren();
        } else if (!suivi.data?.length) {
          zoneTerme.replaceChildren(sectionMessage(`Comment évolue « ${termeCourant} » ?`, sousTitre, 'Aucune donnée sur cette période'));
        } else {
          zoneTerme.replaceChildren(blocCourbe({
            titre: `Comment évolue « ${termeCourant} » ?`,
            jours,
            lignes: completer(suivi.data),
            unite: 'recherches',
            libelleSerie: `Recherches « ${termeCourant} »`,
            couleur: COULEURS.ocre,
            remplissage: 'rgba(133, 79, 11, 0.10)',
            axeX: pasChoisi === 'semaine' ? 'Semaine' : 'Jour',
          }));
        }

        if (nonSatisfaite.error) {
          erreurs.push('Demande non satisfaite : ' + nonSatisfaite.error.message);
          zoneNonSatisfaite.replaceChildren();
        } else {
          const lignes = (nonSatisfaite.data ?? []).map((l) => ({
            nom: l.terme ?? '—',
            total: Number(l.recherches) || 0,
            precedent: null,
            variation: null,
            part: null,
          }));
          const sommeAffichee = lignes.reduce((s, l) => s + l.total, 0);
          for (const l of lignes) l.part = sommeAffichee ? (l.total * 100) / sommeAffichee : null;
          zoneNonSatisfaite.replaceChildren(lignes.length
            ? blocBarres({
              titre: titreNonSatisfaite,
              jours, lignes, total: sommeAffichee,
              unite: 'recherches sans offre', partLibelle: 'des recherches sans offre affichées',
              enteteNom: 'Terme', axeX: 'Terme',
              comparaison: false, couleurFixe: COULEURS.gris,
              noteComparaison: 'Comparaison indisponible : barres grises, aucune période précédente pour ce classement.',
            })
            : sectionMessage(titreNonSatisfaite, sousTitre, 'Aucune donnée sur cette période'));
        }

        msg.replaceChildren(...erreurs.map((e) => el('p', {}, e)));
      }

      zone.append(
        el('div', { class: 'bar' },
          el('label', {}, 'Période', periode),
          el('label', {}, 'Pas', pas),
          el('label', {}, 'Barres affichées', quantite),
          el('label', {}, 'Terme à suivre', champTerme),
          el('button', { class: 'btn', onclick: suivre }, 'Suivre')),
        zoneRecherches,
        zoneTerme,
        zoneNonSatisfaite);
      charger();
    }

    // ----- Onglet Prix -----
    function ongletPrix() {
      const gen = generation;
      let jetonPrix = 0;
      let selection = null;
      let medicaments = [];
      const erreurs = new Map();
      const recherche = el('input', {
        placeholder: 'Nom du médicament',
        'aria-label': 'Rechercher un médicament',
        oninput: filtrer,
      });
      const liste = el('div', { class: 'liste-medicaments' });
      const zoneTableau = el('div', {}, vide('Sélectionne un médicament pour afficher les prix par pharmacie.'));
      const zoneCourbe = el('div', {}, sectionMessage('Comment le prix de ce médicament évolue-t-il ?', null, 'Sélectionne un médicament pour afficher l\'évolution.'));
      const zoneClassement = el('div');

      const normaliser = (s) => (s ?? '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().trim().replace(/\s+/g, ' ');

      // Chaque bloc garde son erreur : un échec du classement ne peut pas effacer celui d'un autre bloc.
      function poserErreur(cle, texte) {
        if (texte) erreurs.set(cle, texte); else erreurs.delete(cle);
        msg.replaceChildren(...[...erreurs.values()].map((t) => el('p', {}, t)));
      }

      function boutonMedicament(m) {
        const choisi = selection?.id === m.id;
        return el('button', {
          class: 'lien' + (choisi ? ' on' : ''),
          'aria-pressed': choisi ? 'true' : 'false',
          onclick: () => choisir(m),
        }, m.nom ?? '—');
      }

      function filtrer() {
        const q = normaliser(recherche.value);
        const visibles = medicaments.filter((m) => !q || normaliser(m.nom).includes(q));
        liste.replaceChildren(...(visibles.length
          ? visibles.map(boutonMedicament)
          : [vide(medicaments.length ? 'Aucun médicament ne correspond.' : 'Aucun médicament.')]));
      }

      function disponibilite(v) {
        if (v === 'disponible') return el('span', { class: 'b ok' }, v);
        if (!v) return el('span', { class: 'b wa' }, 'Non renseignée');
        return el('span', { class: 'b er' }, v);
      }

      async function choisir(m) {
        selection = m;
        const courante = ++jetonPrix;
        const titreEvolution = `Comment le prix de « ${m.nom ?? 'ce médicament'} » évolue-t-il ?`;
        detruireGraphiques();
        poserErreur('tableau', null);
        poserErreur('courbe', null);
        zoneTableau.replaceChildren(vide('Chargement…'));
        zoneCourbe.replaceChildren(sectionMessage(titreEvolution, null, 'Chargement…'));
        filtrer();

        const [tableau, evolution] = await Promise.all([
          appeler(sb.rpc('stats_prix_par_medicament', { id_medicament: m.id })),
          appeler(sb.rpc('stats_prix_evolution', { id_medicament: m.id, jours: 90, pas: 'semaine' })),
        ]);
        if (courante !== jetonPrix || gen !== generation) return;

        if (tableau.error) {
          poserErreur('tableau', 'Prix par pharmacie : ' + tableau.error.message);
          zoneTableau.replaceChildren();
        } else if (!tableau.data?.length) {
          zoneTableau.replaceChildren(vide('Aucune offre pour ce médicament.'));
        } else {
          const lignes = [...tableau.data].sort((a, b) => Number(a.prix) - Number(b.prix)
            || (a.pharmacie ?? '').localeCompare(b.pharmacie ?? '', 'fr', { sensitivity: 'base' }));
          zoneTableau.replaceChildren(el('table', {},
            enteteTableau(['Pharmacie', 'Ville', 'Prix', 'Disponibilité']),
            el('tbody', {}, ...lignes.map((l) => el('tr', {},
              el('td', {}, l.pharmacie ?? '—'),
              el('td', {}, l.ville ?? '—'),
              el('td', {}, nombre(l.prix)),
              el('td', {}, disponibilite(l.disponibilite)))))));
        }

        if (evolution.error) {
          poserErreur('courbe', 'Évolution du prix : ' + evolution.error.message);
          zoneCourbe.replaceChildren();
        } else if (!evolution.data || evolution.data.length < 2) {
          zoneCourbe.replaceChildren(sectionMessage(titreEvolution, sousTitrePeriode(90), 'Historique en cours de constitution'));
        } else {
          const lignes = completerSemaines(evolution.data, 90, { prix_median: null, prix_min: null, prix_max: null });
          zoneCourbe.replaceChildren(blocPrix({ titre: titreEvolution, lignes }));
        }
      }

      async function chargerClassement() {
        const { data, error } = await appeler(sb.rpc('stats_prix_resume', { limite: 10 }));
        if (gen !== generation) return;
        if (error) {
          poserErreur('classement', 'Dispersions de prix : ' + error.message);
          zoneClassement.replaceChildren();
          return;
        }
        poserErreur('classement', null);
        if (!data?.length) {
          zoneClassement.replaceChildren(vide('Aucune dispersion : il faut au moins deux pharmacies pour un même médicament.'));
          return;
        }
        zoneClassement.replaceChildren(el('table', {},
          enteteTableau(['Médicament', 'Pharmacies', 'Prix min', 'Prix médian', 'Prix max', 'Écart']),
          el('tbody', {}, ...data.map((l) => el('tr', {},
            el('td', {}, l.nom ?? '—'),
            el('td', {}, nombre(l.pharmacies)),
            el('td', {}, nombre(l.prix_min)),
            el('td', {}, decimal(l.prix_median)),
            el('td', {}, nombre(l.prix_max)),
            el('td', {}, l.ecart_pct == null ? '—' : decimal(l.ecart_pct) + ' %'))))));
      }

      async function chargerMedicaments() {
        const { data, error } = await appeler(sb.from('medicaments').select('id, nom').order('nom'));
        if (gen !== generation) return;
        if (error) {
          poserErreur('medicaments', 'Médicaments : ' + error.message);
          liste.replaceChildren();
          return;
        }
        poserErreur('medicaments', null);
        medicaments = data ?? [];
        filtrer();
      }

      zone.append(
        el('div', { class: 'bar' }, el('label', {}, 'Rechercher un médicament', recherche)),
        section('Médicaments', liste),
        sectionLarge('Prix par pharmacie', zoneTableau),
        zoneCourbe,
        sectionLarge('Plus fortes dispersions de prix', zoneClassement));
      chargerMedicaments();
      chargerClassement();
    }

    // ----- Onglet Territoire -----
    function ongletTerritoire() {
      const gen = generation;
      let jeton = 0;
      const periode = el('select', { onchange: charger },
        el('option', { value: '7' }, '7 jours'),
        el('option', { value: '30' }, '30 jours'),
        el('option', { value: '90' }, '90 jours'));
      periode.value = '30';
      const zoneZones = el('div');
      const zoneRuptures = el('div');

      // Sans pharmacie, le ratio n'a pas de valeur finie : ces zones passent en tête du tri.
      const ratio = (z) => (Number(z.pharmacies) > 0 ? Number(z.demande) / Number(z.pharmacies) : Infinity);

      async function charger() {
        const courante = ++jeton;
        const [zones, ruptures] = await Promise.all([
          appeler(sb.rpc('stats_demande_zones', { jours: Number(periode.value), precision: 0.05, seuil: 5 })),
          appeler(sb.rpc('stats_ruptures', { limite: 20 })),
        ]);
        if (courante !== jeton || gen !== generation) return;

        const erreurs = [];
        if (zones.error) {
          erreurs.push('Zones de demande : ' + zones.error.message);
          zoneZones.replaceChildren();
        } else if (!zones.data?.length) {
          zoneZones.replaceChildren(vide('Aucune donnée sur cette période'));
        } else {
          const lignes = [...zones.data].sort((a, b) => {
            const ra = ratio(a);
            const rb = ratio(b);
            if (ra !== rb) return rb - ra;
            return Number(b.demande) - Number(a.demande);
          });
          zoneZones.replaceChildren(el('table', {},
            enteteTableau(['Latitude du centre', 'Longitude du centre', 'Demande', 'Pharmacies', 'Demande par pharmacie', 'État']),
            el('tbody', {}, ...lignes.map((z) => el('tr', {},
              el('td', {}, coordonnee(z.lat_centre)),
              el('td', {}, coordonnee(z.lon_centre)),
              el('td', {}, nombre(z.demande)),
              el('td', {}, nombre(z.pharmacies)),
              el('td', {}, Number(z.pharmacies) > 0 ? decimal(ratio(z)) : '—'),
              el('td', {}, Number(z.pharmacies) > 0 ? '—' : el('span', { class: 'b er' }, 'Sous-desservie')))))));
        }

        if (ruptures.error) {
          erreurs.push('Ruptures par ville : ' + ruptures.error.message);
          zoneRuptures.replaceChildren();
        } else if (!ruptures.data?.length) {
          zoneRuptures.replaceChildren(vide('Aucune offre enregistrée.'));
        } else {
          zoneRuptures.replaceChildren(el('table', {},
            enteteTableau(['Ville', 'Offres', 'En rupture', 'Taux de rupture']),
            el('tbody', {}, ...ruptures.data.map((l) => el('tr', {},
              el('td', {}, l.ville ?? '—'),
              el('td', {}, nombre(l.total_offres)),
              el('td', {}, nombre(l.en_rupture)),
              el('td', {}, l.taux_pct == null ? '—' : decimal(l.taux_pct) + ' %'))))));
        }

        msg.replaceChildren(...erreurs.map((e) => el('p', {}, e)));
      }

      zone.append(
        el('div', { class: 'bar' }, el('label', {}, 'Période', periode)),
        sectionLarge('Zones de demande', zoneZones),
        sectionLarge('Ruptures par ville', zoneRuptures));
      charger();
    }

    // ----- Onglet Abonnements -----
    function ongletAbonnements() {
      const gen = generation;
      const zoneExpirations = el('div');

      async function charger() {
        const { data, error } = await appeler(sb.rpc('stats_abonnements_par_mois'));
        if (gen !== generation) return;
        if (error) {
          msg.replaceChildren(el('p', {}, 'Expirations par mois : ' + error.message));
          zoneExpirations.replaceChildren();
          return;
        }
        if (!data?.length) {
          zoneExpirations.replaceChildren(vide('Aucune expiration enregistrée.'));
          return;
        }
        zoneExpirations.replaceChildren(barresExpirations(data));
      }

      zone.append(section('Expirations par mois', zoneExpirations,
        el('p', { class: 'info' }, 'Les barres rouges correspondent aux abonnements déjà expirés.')));
      charger();
    }

    // ----- Onglet Utilisateurs -----
    function ongletUtilisateurs() {
      const gen = generation;
      let jeton = 0;
      const periode = el('select', { onchange: charger },
        el('option', { value: '7' }, '7 jours'),
        el('option', { value: '30' }, '30 jours'),
        el('option', { value: '90' }, '90 jours'));
      periode.value = '30';
      const chargement = el('p', { class: 'info', role: 'status' }, 'Chargement des indicateurs…');
      const erreurs = el('div', { class: 'msg', role: 'alert' });
      const indicateurs = el('div', { class: 'grille-utilisateurs' });
      const graphiques = el('div', { class: 'graphiques-utilisateurs' });
      const jourDouala = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit',
      });
      const etiquetteAxe = new Intl.DateTimeFormat('fr-FR', {
        timeZone: 'UTC', day: '2-digit', month: '2-digit',
      });

      function decalerJour(iso, nombreJours) {
        const date = new Date(`${iso}T00:00:00Z`);
        date.setUTCDate(date.getUTCDate() + nombreJours);
        return date.toISOString().slice(0, 10);
      }

      function debutDouala(iso) {
        return `${iso}T00:00:00+01:00`;
      }

      async function chargerLignes(table, colonnes, debut, fin) {
        const lignes = [];
        const taillePage = 1000;
        let debutPage = 0;
        while (true) {
          const resultat = await appeler(sb.from(table)
            .select(colonnes)
            .gte('created_at', debut)
            .lt('created_at', fin)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(debutPage, debutPage + taillePage - 1));
          if (resultat.error) return resultat;
          const page = resultat.data ?? [];
          lignes.push(...page);
          if (page.length < taillePage) break;
          debutPage += page.length;
        }
        return { data: lignes, error: null };
      }

      function compterParJour(lignes, dates) {
        const comptes = new Map(dates.map((date) => [date, 0]));
        for (const ligne of lignes) {
          const date = jourDouala.format(new Date(ligne.created_at));
          if (comptes.has(date)) comptes.set(date, comptes.get(date) + 1);
        }
        return dates.map((date) => comptes.get(date));
      }

      function carteIndicateur(titre, valeur) {
        return el('section', { class: 'card indicateur-utilisateur' },
          el('p', {}, titre),
          el('strong', {}, valeur));
      }

      function carteCourbe(titre, labels, ensembles, vide, erreur) {
        if (erreur) return sectionMessage(titre, null, 'Données indisponibles.');
        const canvas = el('canvas', { role: 'img', 'aria-label': titre });
        creerGraphique(canvas, {
          type: 'line',
          data: { labels, datasets: ensembles },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: { tooltip: { mode: 'index', intersect: false } },
            scales: {
              x: { ticks: { autoSkip: true, maxTicksLimit: 12, maxRotation: 0 } },
              y: { beginAtZero: true, ticks: { precision: 0 } },
            },
          },
        });
        return el('section', { class: 'card carte-graphique' },
          el('h2', {}, titre),
          vide ? el('p', { class: 'info' }, vide) : null,
          conteneurCanvas('graphique--courbe', canvas));
      }

      function carteFournisseurs(lignes, message) {
        if (message) {
          return sectionMessage('Inscriptions par fournisseur', null, message);
        }
        if (!lignes.length) {
          return sectionMessage('Inscriptions par fournisseur', null, 'Aucune donnée sur cette période');
        }
        const canvas = el('canvas', { role: 'img', 'aria-label': 'Inscriptions par fournisseur' });
        const noms = lignes.map((ligne) => ligne.nom);
        creerGraphique(canvas, {
          type: 'bar',
          data: {
            labels: noms,
            datasets: [{
              label: 'Inscriptions',
              data: lignes.map((ligne) => ligne.total),
              backgroundColor: COULEURS.vert,
            }],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
              x: { ticks: { autoSkip: false, maxRotation: 0 } },
              y: { beginAtZero: true, ticks: { precision: 0 } },
            },
          },
        });
        return el('section', { class: 'card carte-graphique' },
          el('h2', {}, 'Inscriptions par fournisseur'),
          el('p', { class: 'commentaire-graphique' }, 'Comptage des enregistrements user_providers créés sur la période.'),
          conteneurCanvas('graphique--barres', canvas));
      }

      async function charger() {
        const courante = ++jeton;
        detruireGraphiques();
        chargement.textContent = 'Chargement des indicateurs…';
        erreurs.replaceChildren();
        indicateurs.replaceChildren();
        graphiques.replaceChildren();

        const jours = Number(periode.value);
        const aujourdHui = isoJour(dateDouala());
        const debutDate = decalerJour(aujourdHui, 1 - jours);
        const finDate = decalerJour(aujourdHui, 1);
        const debut = debutDouala(debutDate);
        const fin = debutDouala(finDate);
        const dates = Array.from({ length: jours }, (_, index) => decalerJour(debutDate, index));
        const labels = dates.map((date) => etiquetteAxe.format(new Date(`${date}T00:00:00Z`)));

        const [total, inscriptions, fournisseurs, recherches, anonymes, consultations] = await Promise.all([
          appeler(sb.from('utilisateur').select('id', { count: 'exact', head: true })),
          chargerLignes('utilisateur', 'id, created_at', debut, fin),
          chargerLignes('user_providers', 'id, provider, created_at', debut, fin),
          // deleted_at masque l'historique dans l'interface utilisateur, pas la recherche réelle : on compte donc ces lignes.
          chargerLignes('historiquerecherche', 'id, created_at', debut, fin),
          chargerLignes('historiqueanonyme', 'id, created_at', debut, fin),
          chargerLignes('consultations', 'id, created_at', debut, fin),
        ]);
        if (courante !== jeton || gen !== generation) return;

        chargement.textContent = '';
        const messagesErreur = [];
        if (total.error) messagesErreur.push('Le nombre total d’utilisateurs est indisponible.');
        if (inscriptions.error) messagesErreur.push('Impossible de charger les inscriptions.');
        if (fournisseurs.error) {
          messagesErreur.push('Impossible de charger les fournisseurs. Vérifiez que la politique RLS superadmin_lecture de user_providers est active.');
        }
        if (recherches.error || anonymes.error) messagesErreur.push('Impossible de charger le volume de recherches.');
        if (consultations.error) messagesErreur.push('Impossible de charger les consultations.');
        erreurs.replaceChildren(...messagesErreur.map((message) => el('p', {}, message)));

        const inscriptionsParJour = compterParJour(inscriptions.data ?? [], dates);
        const recherchesParJour = compterParJour(recherches.data ?? [], dates);
        const anonymesParJour = compterParJour(anonymes.data ?? [], dates);
        const consultationsParJour = compterParJour(consultations.data ?? [], dates);
        const nombreInscriptions = inscriptions.error ? null : (inscriptions.data ?? []).length;
        const nombreRecherches = recherches.error || anonymes.error
          ? null
          : (recherches.data ?? []).length + (anonymes.data ?? []).length;
        const fournisseursParNom = new Map();
        for (const ligne of fournisseurs.data ?? []) {
          const nom = String(ligne.provider ?? '').trim() || 'Non renseigné';
          fournisseursParNom.set(nom, (fournisseursParNom.get(nom) ?? 0) + 1);
        }
        const classementFournisseurs = [...fournisseursParNom.entries()]
          .map(([nom, compte]) => ({ nom, total: compte }))
          .sort((a, b) => b.total - a.total || a.nom.localeCompare(b.nom, 'fr'));

        indicateurs.replaceChildren(
          carteIndicateur('Utilisateurs au total', total.error ? '—' : nombre(total.count)),
          carteIndicateur('Inscriptions sur la période', nombreInscriptions == null ? '—' : nombre(nombreInscriptions)),
          carteIndicateur('Recherches au total', nombreRecherches == null ? '—' : nombre(nombreRecherches)),
          carteIndicateur('Recherches connectées', recherches.error ? '—' : nombre((recherches.data ?? []).length)),
          carteIndicateur('Recherches anonymes', anonymes.error ? '—' : nombre((anonymes.data ?? []).length)),
          carteIndicateur('Consultations de pharmacies', consultations.error ? '—' : nombre((consultations.data ?? []).length)));

        const sousTitre = `Période du ${debutDate} au ${decalerJour(finDate, -1)} (heure de Douala)`;
        graphiques.replaceChildren(
          carteCourbe('Inscriptions dans le temps', labels, [{
            label: 'Inscriptions',
            data: inscriptionsParJour,
            borderColor: COULEURS.vert,
            backgroundColor: 'rgba(15, 110, 86, 0.12)',
            fill: true,
            tension: 0.25,
          }], inscriptions.error
            ? null
            : nombreInscriptions === 0 ? 'Aucune donnée sur cette période.' : null,
          inscriptions.error),
          carteFournisseurs(classementFournisseurs, fournisseurs.error
            ? 'Lecture refusée ou indisponible. Vérifiez la politique RLS superadmin_lecture.'
            : null),
          carteCourbe('Recherches dans le temps', labels, [
            {
              label: 'Connectées',
              data: recherchesParJour,
              borderColor: COULEURS.vert,
              backgroundColor: 'rgba(15, 110, 86, 0.10)',
              tension: 0.25,
            },
            {
              label: 'Anonymes',
              data: anonymesParJour,
              borderColor: COULEURS.ocre,
              backgroundColor: 'rgba(133, 79, 11, 0.10)',
              tension: 0.25,
            },
          ], recherches.error || anonymes.error
            ? null
            : nombreRecherches === 0 ? 'Aucune donnée sur cette période.' : null,
          recherches.error || anonymes.error),
          carteCourbe('Consultations de fiche pharmacie', labels, [{
            label: 'Consultations',
            data: consultationsParJour,
            borderColor: COULEURS.ocre,
            backgroundColor: 'rgba(133, 79, 11, 0.10)',
            fill: true,
            tension: 0.25,
          }], consultations.error
            ? null
            : (consultations.data ?? []).length === 0 ? 'Aucune donnée sur cette période.' : null,
          consultations.error));
        const titrePeriode = el('p', { class: 'sous-titre' }, sousTitre);
        graphiques.prepend(titrePeriode);
      }

      // ----- Tableau de recherche des utilisateurs & vue détail -----
      const COLONNES_UTILISATEUR = 'id, nom, prenom, email, created_at';
      const TAILLE_PAGE_UTILISATEURS = 25;
      const TAILLE_PAGE_DETAIL = 15;
      let pageUtilisateurs = 0;
      let jetonListe = 0;
      let jetonDetail = 0;
      let utilisateurActif = null;
      let minuteurRecherche = null;

      const champRechercheUser = el('input', {
        placeholder: 'Nom, prénom ou e-mail',
        'aria-label': 'Rechercher un utilisateur par nom ou e-mail',
        oninput: () => {
          clearTimeout(minuteurRecherche);
          minuteurRecherche = setTimeout(() => {
            pageUtilisateurs = 0;
            chargerListeUtilisateurs();
          }, 250);
        },
        onkeydown: (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            clearTimeout(minuteurRecherche);
            pageUtilisateurs = 0;
            chargerListeUtilisateurs();
          }
        },
      });
      const zoneListeUtilisateurs = el('div');
      const zoneDetailUtilisateur = el('div');

      const formaterDateHeure = (v) => (v ? new Date(v).toLocaleString('fr-FR') : '—');

      async function chargerNomsParIds(table, ids) {
        const uniques = [...new Set((ids ?? []).filter((id) => id != null))];
        if (!uniques.length) return { map: new Map(), error: null };
        const { data, error } = await appeler(sb.from(table).select('id, nom').in('id', uniques));
        if (error) return { map: new Map(), error };
        return { map: new Map((data ?? []).map((r) => [r.id, r.nom])), error: null };
      }

      async function chargerListeUtilisateurs() {
        const courante = ++jetonListe;
        zoneListeUtilisateurs.replaceChildren(el('p', { class: 'info', role: 'status' }, 'Chargement des utilisateurs…'));

        const terme = champRechercheUser.value.trim().replace(/[,()]/g, ' ');
        const debut = pageUtilisateurs * TAILLE_PAGE_UTILISATEURS;
        const fin = debut + TAILLE_PAGE_UTILISATEURS - 1;

        let requete = sb.from('utilisateur')
          .select(COLONNES_UTILISATEUR, { count: 'exact' })
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(debut, fin);

        if (terme) {
          requete = requete.or(`nom.ilike.%${terme}%,prenom.ilike.%${terme}%,email.ilike.%${terme}%`);
        }

        const resUsers = await appeler(requete);
        if (courante !== jetonListe || gen !== generation) return;

        if (resUsers.error) {
          zoneListeUtilisateurs.replaceChildren(
            el('p', { class: 'msg', role: 'alert' }, 'Impossible de charger les utilisateurs : ' + resUsers.error.message));
          return;
        }

        const users = resUsers.data ?? [];
        const totalUsers = resUsers.count ?? users.length;
        const totalPages = Math.max(1, Math.ceil(totalUsers / TAILLE_PAGE_UTILISATEURS));
        if (pageUtilisateurs >= totalPages && totalUsers > 0) {
          pageUtilisateurs = totalPages - 1;
          chargerListeUtilisateurs();
          return;
        }

        if (!users.length) {
          zoneListeUtilisateurs.replaceChildren(
            el('p', { class: 'info' }, terme ? 'Aucun utilisateur ne correspond à cette recherche.' : 'Aucun utilisateur enregistré.'));
          return;
        }

        const ids = users.map((u) => u.id);
        const [resRech, resCons] = await Promise.all([
          appeler(sb.from('historiquerecherche').select('id_utilisateur').in('id_utilisateur', ids)),
          appeler(sb.from('consultations').select('id_utilisateur').in('id_utilisateur', ids)),
        ]);
        if (courante !== jetonListe || gen !== generation) return;

        const comptesRech = new Map();
        if (!resRech.error) {
          for (const r of resRech.data ?? []) {
            comptesRech.set(r.id_utilisateur, (comptesRech.get(r.id_utilisateur) ?? 0) + 1);
          }
        }
        const comptesCons = new Map();
        if (!resCons.error) {
          for (const c of resCons.data ?? []) {
            comptesCons.set(c.id_utilisateur, (comptesCons.get(c.id_utilisateur) ?? 0) + 1);
          }
        }

        const erreursComptage = [];
        if (resRech.error) erreursComptage.push('Recherches par utilisateur indisponibles.');
        if (resCons.error) erreursComptage.push('Consultations par utilisateur indisponibles.');

        const lignes = users.map((u) => {
          const selectionne = utilisateurActif?.id === u.id;
          return el('tr', {
            class: 'ligne-cliquable' + (selectionne ? ' on' : ''),
            tabindex: '0',
            'aria-selected': selectionne ? 'true' : 'false',
            onclick: () => ouvrirDetailUtilisateur(u),
            onkeydown: (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                ouvrirDetailUtilisateur(u);
              }
            },
          },
          el('td', {}, u.nom ?? '—'),
          el('td', {}, u.prenom ?? '—'),
          el('td', {}, u.email ?? '—'),
          el('td', {}, formaterDateHeure(u.created_at)),
          el('td', {}, resRech.error ? '—' : nombre(comptesRech.get(u.id) ?? 0)),
          el('td', {}, resCons.error ? '—' : nombre(comptesCons.get(u.id) ?? 0)));
        });

        const pagination = el('div', { class: 'pagination' },
          el('button', {
            class: 'btn',
            type: 'button',
            disabled: pageUtilisateurs <= 0 ? 'disabled' : null,
            onclick: () => { pageUtilisateurs -= 1; chargerListeUtilisateurs(); },
          }, 'Précédent'),
          el('span', { class: 'info' }, `Page ${pageUtilisateurs + 1} / ${totalPages} (${nombre(totalUsers)} utilisateurs)`),
          el('button', {
            class: 'btn',
            type: 'button',
            disabled: pageUtilisateurs + 1 >= totalPages ? 'disabled' : null,
            onclick: () => { pageUtilisateurs += 1; chargerListeUtilisateurs(); },
          }, 'Suivant'));

        zoneListeUtilisateurs.replaceChildren(
          erreursComptage.length ? el('div', { class: 'msg', role: 'alert' }, ...erreursComptage.map((m) => el('p', {}, m))) : null,
          el('div', { class: 'sc' },
            el('table', { class: 'plate' },
              enteteTableau(['Nom', 'Prénom', 'E-mail', 'Inscription', 'Recherches', 'Consultations']),
              el('tbody', {}, ...lignes))),
          pagination);
      }

      async function ouvrirDetailUtilisateur(u) {
        utilisateurActif = u;
        const courante = ++jetonDetail;
        let pageRech = 0;
        let pageCons = 0;

        for (const tr of zoneListeUtilisateurs.querySelectorAll('tr.ligne-cliquable')) {
          tr.classList.remove('on');
          tr.setAttribute('aria-selected', 'false');
        }

        const zoneCompte = el('div', {}, el('p', { class: 'info' }, 'Chargement du compte…'));
        const zoneRecherches = el('div', {}, el('p', { class: 'info' }, 'Chargement des recherches…'));
        const zoneConsultations = el('div', {}, el('p', { class: 'info' }, 'Chargement des consultations…'));

        const titre = [u.prenom, u.nom].filter(Boolean).join(' ') || u.email || `Utilisateur #${u.id}`;
        zoneDetailUtilisateur.replaceChildren(
          el('section', { class: 'card carte-graphique' },
            el('div', { class: 'top' },
              el('h2', {}, `Détail : ${titre}`),
              el('button', {
                class: 'btn',
                type: 'button',
                onclick: () => {
                  utilisateurActif = null;
                  zoneDetailUtilisateur.replaceChildren();
                },
              }, 'Fermer')),
            zoneCompte,
            el('h3', {}, 'Recherches récentes'),
            zoneRecherches,
            el('h3', {}, 'Consultations récentes'),
            zoneConsultations));

        zoneDetailUtilisateur.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

        async function chargerCompte() {
          let resProv = await appeler(sb.from('user_providers').select('provider, created_at').eq('user_id', u.id));
          if (resProv.error && resProv.error.code === '42703') {
            resProv = await appeler(sb.from('user_providers').select('provider, created_at').eq('id_utilisateur', u.id));
          }
          if (courante !== jetonDetail || gen !== generation) return;

          let texteFournisseurs = 'Aucun';
          if (resProv.error) {
            texteFournisseurs = 'Indisponible (' + resProv.error.message + ')';
          } else if (resProv.data?.length) {
            texteFournisseurs = [...new Set(resProv.data.map((p) => String(p.provider ?? '').trim() || 'Non renseigné'))].join(', ');
          }

          zoneCompte.replaceChildren(
            el('div', { class: 'grille-utilisateurs' },
              carteIndicateur('Nom', u.nom ?? '—'),
              carteIndicateur('Prénom', u.prenom ?? '—'),
              carteIndicateur('E-mail', u.email ?? '—'),
              carteIndicateur('Inscription', formaterDateHeure(u.created_at)),
              carteIndicateur('Fournisseur(s)', texteFournisseurs)));
        }

        async function chargerRecherchesDetail() {
          zoneRecherches.replaceChildren(el('p', { class: 'info' }, 'Chargement des recherches…'));
          const debut = pageRech * TAILLE_PAGE_DETAIL;
          const fin = debut + TAILLE_PAGE_DETAIL - 1;
          const res = await appeler(sb.from('historiquerecherche')
            .select('*', { count: 'exact' })
            .eq('id_utilisateur', u.id)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .range(debut, fin));
          if (courante !== jetonDetail || gen !== generation) return;

          if (res.error) {
            zoneRecherches.replaceChildren(el('p', { class: 'msg', role: 'alert' }, 'Recherches indisponibles : ' + res.error.message));
            return;
          }
          const rows = res.data ?? [];
          const total = res.count ?? rows.length;
          if (!rows.length) {
            zoneRecherches.replaceChildren(el('p', { class: 'info' }, 'Aucune recherche enregistrée pour cet utilisateur.'));
            return;
          }

          const medIds = rows.map((r) => r.id_medicament_resolu).filter((id) => id != null);
          const { map: medParId } = await chargerNomsParIds('medicaments', medIds);
          if (courante !== jetonDetail || gen !== generation) return;

          const totalPages = Math.max(1, Math.ceil(total / TAILLE_PAGE_DETAIL));
          zoneRecherches.replaceChildren(
            el('div', { class: 'sc' },
              el('table', { class: 'plate' },
                enteteTableau(['Date', 'Recherche', 'Médicament résolu']),
                el('tbody', {}, ...rows.map((r) => {
                  const texte = r.terme ?? r.requete ?? r.recherche ?? r.texte ?? r.query ?? '—';
                  const med = r.id_medicament_resolu != null
                    ? (medParId.get(r.id_medicament_resolu) ?? `#${r.id_medicament_resolu}`)
                    : '—';
                  return el('tr', {},
                    el('td', {}, formaterDateHeure(r.created_at)),
                    el('td', {}, texte),
                    el('td', {}, med));
                })))),
            el('div', { class: 'pagination' },
              el('button', {
                class: 'btn',
                type: 'button',
                disabled: pageRech <= 0 ? 'disabled' : null,
                onclick: () => { pageRech -= 1; chargerRecherchesDetail(); },
              }, 'Précédent'),
              el('span', { class: 'info' }, `Page ${pageRech + 1} / ${totalPages} (${nombre(total)})`),
              el('button', {
                class: 'btn',
                type: 'button',
                disabled: pageRech + 1 >= totalPages ? 'disabled' : null,
                onclick: () => { pageRech += 1; chargerRecherchesDetail(); },
              }, 'Suivant')));
        }

        async function chargerConsultationsDetail() {
          zoneConsultations.replaceChildren(el('p', { class: 'info' }, 'Chargement des consultations…'));
          const debut = pageCons * TAILLE_PAGE_DETAIL;
          const fin = debut + TAILLE_PAGE_DETAIL - 1;
          const res = await appeler(sb.from('consultations')
            .select('id, created_at, id_medicament, id_pharmacie', { count: 'exact' })
            .eq('id_utilisateur', u.id)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .range(debut, fin));
          if (courante !== jetonDetail || gen !== generation) return;

          if (res.error) {
            zoneConsultations.replaceChildren(el('p', { class: 'msg', role: 'alert' }, 'Consultations indisponibles : ' + res.error.message));
            return;
          }
          const rows = res.data ?? [];
          const total = res.count ?? rows.length;
          if (!rows.length) {
            zoneConsultations.replaceChildren(el('p', { class: 'info' }, 'Aucune consultation enregistrée pour cet utilisateur.'));
            return;
          }

          const [meds, pharms] = await Promise.all([
            chargerNomsParIds('medicaments', rows.map((r) => r.id_medicament)),
            chargerNomsParIds('pharmacies', rows.map((r) => r.id_pharmacie)),
          ]);
          if (courante !== jetonDetail || gen !== generation) return;

          const totalPages = Math.max(1, Math.ceil(total / TAILLE_PAGE_DETAIL));
          zoneConsultations.replaceChildren(
            el('div', { class: 'sc' },
              el('table', { class: 'plate' },
                enteteTableau(['Date', 'Médicament', 'Pharmacie visitée']),
                el('tbody', {}, ...rows.map((r) => el('tr', {},
                  el('td', {}, formaterDateHeure(r.created_at)),
                  el('td', {}, r.id_medicament != null ? (meds.map.get(r.id_medicament) ?? `#${r.id_medicament}`) : '—'),
                  el('td', {}, r.id_pharmacie != null ? (pharms.map.get(r.id_pharmacie) ?? `#${r.id_pharmacie}`) : '—')))))),
            el('div', { class: 'pagination' },
              el('button', {
                class: 'btn',
                type: 'button',
                disabled: pageCons <= 0 ? 'disabled' : null,
                onclick: () => { pageCons -= 1; chargerConsultationsDetail(); },
              }, 'Précédent'),
              el('span', { class: 'info' }, `Page ${pageCons + 1} / ${totalPages} (${nombre(total)})`),
              el('button', {
                class: 'btn',
                type: 'button',
                disabled: pageCons + 1 >= totalPages ? 'disabled' : null,
                onclick: () => { pageCons += 1; chargerConsultationsDetail(); },
              }, 'Suivant')));
        }

        await Promise.all([
          chargerCompte(),
          chargerRecherchesDetail(),
          chargerConsultationsDetail(),
        ]);
      }

      zone.append(
        el('div', { class: 'bar' }, el('label', {}, 'Période', periode)),
        chargement,
        erreurs,
        indicateurs,
        graphiques,
        sectionLarge('Annuaire des utilisateurs',
          el('div', { class: 'bar' }, el('label', {}, 'Rechercher un utilisateur', champRechercheUser)),
          zoneListeUtilisateurs),
        zoneDetailUtilisateur);
      charger();
      chargerListeUtilisateurs();
    }

    // ----- Onglet Marché -----
    function ongletMarche() {
      const gen = generation;
      let jeton = 0;
      let cache = null;

      const periode = el('select', { onchange: charger },
        el('option', { value: '7' }, '7 jours'),
        el('option', { value: '30' }, '30 jours'),
        el('option', { value: '90' }, '90 jours'));
      periode.value = '30';

      const villeSelect = el('select', { onchange: () => { if (cache) afficher(); } },
        el('option', { value: '' }, 'Toutes les villes'));

      const chargement = el('p', { class: 'info', role: 'status' }, 'Chargement des indicateurs…');
      const erreurs = el('div', { class: 'msg', role: 'alert' });
      const indicateurs = el('div', { class: 'grille-utilisateurs' });
      const graphiques = el('div', { class: 'graphiques-utilisateurs' });
      const zoneNonCouverte = el('div');
      const zoneReactivite = el('div');

      const jourDouala = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit',
      });
      const etiquetteAxe = new Intl.DateTimeFormat('fr-FR', {
        timeZone: 'UTC', day: '2-digit', month: '2-digit',
      });

      function decalerJour(iso, nombreJours) {
        const date = new Date(`${iso}T00:00:00Z`);
        date.setUTCDate(date.getUTCDate() + nombreJours);
        return date.toISOString().slice(0, 10);
      }

      function debutDouala(iso) {
        return `${iso}T00:00:00+01:00`;
      }

      async function chargerLignesPeriode(table, colonnes, debut, fin) {
        const lignes = [];
        const taillePage = 1000;
        let debutPage = 0;
        while (true) {
          const resultat = await appeler(sb.from(table)
            .select(colonnes)
            .gte('created_at', debut)
            .lt('created_at', fin)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(debutPage, debutPage + taillePage - 1));
          if (resultat.error) return resultat;
          const page = resultat.data ?? [];
          lignes.push(...page);
          if (page.length < taillePage) break;
          debutPage += page.length;
        }
        return { data: lignes, error: null };
      }

      async function chargerToutesLignes(table, colonnes) {
        const lignes = [];
        const taillePage = 1000;
        let debutPage = 0;
        while (true) {
          const resultat = await appeler(sb.from(table)
            .select(colonnes)
            .order('id', { ascending: true })
            .range(debutPage, debutPage + taillePage - 1));
          if (resultat.error) return resultat;
          const page = resultat.data ?? [];
          lignes.push(...page);
          if (page.length < taillePage) break;
          debutPage += page.length;
        }
        return { data: lignes, error: null };
      }

      const nomVille = (v) => String(v ?? '').trim() || 'Non renseignée';
      const estActiveVisible = (p) => p && p.statut === 'actif' && p.visible === true;
      const estDisponible = (dispo) => String(dispo ?? '').trim().toLowerCase() === 'disponible';
      const estEnRupture = (dispo) => {
        const val = String(dispo ?? '').trim().toLowerCase();
        return val !== '' && val !== 'disponible';
      };

      function formaterDureeMs(ms) {
        if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
        const minutes = Math.round(ms / 60000);
        if (minutes < 1) return '< 1 min';
        if (minutes < 60) return `${nombre(minutes)} min`;
        const heures = Math.floor(minutes / 60);
        const resteMin = minutes % 60;
        if (heures < 24) return resteMin ? `${nombre(heures)} h ${resteMin} min` : `${nombre(heures)} h`;
        const jours = Math.floor(heures / 24);
        const resteH = heures % 24;
        return resteH ? `${nombre(jours)} j ${resteH} h` : `${nombre(jours)} j`;
      }

      function carteIndicateur(titre, valeur) {
        return el('section', { class: 'card indicateur-utilisateur' },
          el('p', {}, titre),
          el('strong', {}, valeur));
      }

      function carteBarres(titre, sousTitre, labels, valeurs, libelleSerie, couleur, commentaire) {
        const canvas = el('canvas', { role: 'img', 'aria-label': titre });
        creerGraphique(canvas, {
          type: 'bar',
          data: {
            labels,
            datasets: [{
              label: libelleSerie,
              data: valeurs,
              backgroundColor: couleur,
            }],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
              x: { ticks: { autoSkip: false, maxRotation: 35, minRotation: 0 } },
              y: { beginAtZero: true, ticks: { precision: 0 } },
            },
          },
        });
        return el('section', { class: 'card carte-graphique' },
          el('h2', {}, titre),
          sousTitre ? el('p', { class: 'sous-titre' }, sousTitre) : null,
          commentaire ? el('p', { class: 'commentaire-graphique' }, commentaire) : null,
          conteneurCanvas('graphique--barres', canvas));
      }

      function carteCourbeMulti(titre, sousTitre, labels, datasets, commentaire) {
        const canvas = el('canvas', { role: 'img', 'aria-label': titre });
        creerGraphique(canvas, {
          type: 'line',
          data: { labels, datasets },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: { tooltip: { mode: 'index', intersect: false } },
            scales: {
              x: { ticks: { autoSkip: true, maxTicksLimit: 12, maxRotation: 0 } },
              y: {
                beginAtZero: false,
                title: { display: true, text: 'Prix moyen (FCFA)', font: { size: 12 }, color: COULEURS.discret },
              },
            },
          },
        });
        return el('section', { class: 'card carte-graphique' },
          el('h2', {}, titre),
          sousTitre ? el('p', { class: 'sous-titre' }, sousTitre) : null,
          commentaire ? el('p', { class: 'commentaire-graphique' }, commentaire) : null,
          conteneurCanvas('graphique--courbe', canvas));
      }

      function roleMessage(m) {
        const brut = String(m.sender_role ?? m.auteur_role ?? m.role ?? m.expediteur ?? m.type_expediteur ?? '')
          .trim().toLowerCase();
        if (brut.includes('pharm')) return 'pharmacie';
        if (brut.includes('client') || brut.includes('user') || brut.includes('util') || brut.includes('patient')) return 'client';
        if (typeof m.is_from_pharmacy === 'boolean') return m.is_from_pharmacy ? 'pharmacie' : 'client';
        if (typeof m.est_pharmacie === 'boolean') return m.est_pharmacie ? 'pharmacie' : 'client';
        return null;
      }

      function afficher() {
        if (!cache) return;
        const {
          debutDate, finDate, dates, labels,
          pharmacies, medicaments, offres, consultations, historique, messages, discussions,
        } = cache;

        detruireGraphiques();
        const villeChoisie = villeSelect.value;
        const sousTitre = `Période du ${debutDate} au ${decalerJour(finDate, -1)} (heure de Douala)`;

        const pharmacieParId = new Map((pharmacies.data ?? []).map((p) => [p.id, p]));
        const medicamentParId = new Map((medicaments.data ?? []).map((m) => [m.id, m]));
        const offreParId = new Map((offres.data ?? []).map((o) => [o.id, o]));
        const discussionParId = new Map((discussions.data ?? []).map((d) => [d.id, d]));

        // --- 1. Demande par ville (consultations + pharmacies + medicaments) ---
        const erreurDemande = pharmacies.error || medicaments.error || consultations.error;
        const demandesParVilleMed = new Map();
        const totalConsultationsVille = new Map();
        let nbConsultationsFiltrees = 0;

        if (!erreurDemande) {
          for (const c of consultations.data ?? []) {
            const p = pharmacieParId.get(c.id_pharmacie);
            const ville = nomVille(p?.ville);
            totalConsultationsVille.set(ville, (totalConsultationsVille.get(ville) ?? 0) + 1);
            if (villeChoisie && ville !== villeChoisie) continue;
            nbConsultationsFiltrees += 1;
            const medId = c.id_medicament;
            if (medId == null) continue;
            const cle = `${ville}::${medId}`;
            const precedent = demandesParVilleMed.get(cle) ?? { ville, medId, total: 0 };
            precedent.total += 1;
            demandesParVilleMed.set(cle, precedent);
          }
        }

        const classementDemande = [...demandesParVilleMed.values()]
          .map((item) => ({
            ...item,
            nom: medicamentParId.get(item.medId)?.nom ?? `Médicament #${item.medId}`,
          }))
          .sort((a, b) => b.total - a.total || a.nom.localeCompare(b.nom, 'fr'));
        const topDemande = classementDemande.slice(0, 10);

        let blocDemande;
        if (erreurDemande) {
          blocDemande = sectionMessage('Demande par ville', sousTitre, 'Données indisponibles.');
        } else if (!topDemande.length) {
          blocDemande = sectionMessage('Demande par ville', sousTitre,
            villeChoisie
              ? `Aucune consultation enregistrée à ${villeChoisie} sur cette période.`
              : 'Aucune consultation enregistrée sur cette période.');
        } else {
          const etiquettes = topDemande.map((d) => (villeChoisie ? d.nom : `${d.nom} (${d.ville})`));
          blocDemande = carteBarres(
            villeChoisie ? `Demande à ${villeChoisie}` : 'Demande par ville (toute la plateforme)',
            sousTitre,
            etiquettes.map((t) => (t.length > 22 ? `${t.slice(0, 22)}…` : t)),
            topDemande.map((d) => d.total),
            'Consultations',
            COULEURS.vert,
            'Classement des médicaments les plus consultés sur la période.');
        }

        // --- 2. Demande non couverte (JS : consultations + offres + pharmacies) ---
        const erreurNonCouverte = erreurDemande || offres.error;
        const offresActivesParVilleMed = new Map();
        if (!erreurNonCouverte) {
          for (const o of offres.data ?? []) {
            const p = pharmacieParId.get(o.id_pharmacie);
            if (!estActiveVisible(p)) continue;
            const ville = nomVille(p.ville);
            const cle = `${ville}::${o.id_medicament}`;
            const liste = offresActivesParVilleMed.get(cle) ?? [];
            liste.push(o);
            offresActivesParVilleMed.set(cle, liste);
          }
        }

        const demandesNonCouvertes = [];
        if (!erreurNonCouverte) {
          for (const item of classementDemande) {
            const cle = `${item.ville}::${item.medId}`;
            const offresVille = offresActivesParVilleMed.get(cle) ?? [];
            if (offresVille.length === 0) {
              demandesNonCouvertes.push({ ...item, raison: 'Aucune offre active', classe: 'er' });
            } else if (!offresVille.some((o) => estDisponible(o.disponibilite))) {
              demandesNonCouvertes.push({ ...item, raison: 'Toutes en rupture', classe: 'wa' });
            }
          }
        }

        if (erreurNonCouverte) {
          zoneNonCouverte.replaceChildren(sectionMessage('Demande non couverte', sousTitre, 'Données indisponibles.'));
        } else if (!demandesNonCouvertes.length) {
          zoneNonCouverte.replaceChildren(sectionMessage('Demande non couverte', sousTitre,
            villeChoisie
              ? `Aucune demande non couverte détectée à ${villeChoisie} sur cette période.`
              : 'Aucune demande non couverte détectée sur cette période.'));
        } else {
          zoneNonCouverte.replaceChildren(sectionLarge('Demande non couverte',
            el('p', { class: 'sous-titre' },
              `${sousTitre} — médicaments consultés sans pharmacie active/visible ou dont toutes les offres sont en rupture.`),
            el('table', { class: 'plate' },
              enteteTableau(['Médicament', 'Ville', 'Consultations', 'Couverture']),
              el('tbody', {}, ...demandesNonCouvertes.slice(0, 25).map((d) => el('tr', {},
                el('td', {}, d.nom),
                el('td', {}, d.ville),
                el('td', {}, nombre(d.total)),
                el('td', {}, el('span', { class: `b ${d.classe}` }, d.raison))))))));
        }

        // --- 3. Marché du stock (offres_historique) ---
        const erreurStock = historique.error || pharmacies.error || medicaments.error;
        const rupturesParVille = new Map();
        const dureesRuptureMs = [];
        const evenementsParOffre = new Map();
        const prixParMedJour = new Map();
        const comptesSuiviMed = new Map();
        let totalRupturesPeriode = 0;

        if (!erreurStock) {
          for (const h of historique.data ?? []) {
            const idOffre = h.id_offre ?? h.offre_id;
            const offre = idOffre != null ? offreParId.get(idOffre) : null;
            const idPharmacie = h.id_pharmacie ?? offre?.id_pharmacie;
            const idMedicament = h.id_medicament ?? offre?.id_medicament;
            const pharmacie = idPharmacie != null ? pharmacieParId.get(idPharmacie) : null;
            const ville = nomVille(pharmacie?.ville);
            const dispo = h.disponibilite ?? h.nouvelle_disponibilite ?? h.statut;
            const prix = h.prix ?? h.nouveau_prix;
            const ts = h.created_at ?? h.cree_le ?? h.date;

            if (estEnRupture(dispo)) {
              totalRupturesPeriode += 1;
              rupturesParVille.set(ville, (rupturesParVille.get(ville) ?? 0) + 1);
            }

            if (ts && (idOffre != null || (idPharmacie != null && idMedicament != null))) {
              const cleOffre = idOffre != null ? `o:${idOffre}` : `pm:${idPharmacie}:${idMedicament}`;
              const liste = evenementsParOffre.get(cleOffre) ?? [];
              liste.push({ ts: new Date(ts).getTime(), dispo });
              evenementsParOffre.set(cleOffre, liste);
            }

            if (idMedicament != null && prix != null && Number.isFinite(Number(prix)) && ts) {
              const jour = jourDouala.format(new Date(ts));
              comptesSuiviMed.set(idMedicament, (comptesSuiviMed.get(idMedicament) ?? 0) + 1);
              let parJour = prixParMedJour.get(idMedicament);
              if (!parJour) {
                parJour = new Map();
                prixParMedJour.set(idMedicament, parJour);
              }
              const listePrix = parJour.get(jour) ?? [];
              listePrix.push(Number(prix));
              parJour.set(jour, listePrix);
            }
          }

          for (const evts of evenementsParOffre.values()) {
            evts.sort((a, b) => a.ts - b.ts);
            let debutRupture = null;
            for (const ev of evts) {
              if (!Number.isFinite(ev.ts)) continue;
              if (estEnRupture(ev.dispo)) {
                if (debutRupture == null) debutRupture = ev.ts;
              } else if (estDisponible(ev.dispo) && debutRupture != null) {
                if (ev.ts >= debutRupture) dureesRuptureMs.push(ev.ts - debutRupture);
                debutRupture = null;
              }
            }
          }
        }

        const dureeMoyenneRuptureMs = moyenneDe(dureesRuptureMs);
        const topRupturesVilles = [...rupturesParVille.entries()]
          .map(([ville, total]) => ({ ville, total }))
          .sort((a, b) => b.total - a.total || a.ville.localeCompare(b.ville, 'fr'))
          .slice(0, 10);

        let blocRuptures;
        if (erreurStock) {
          blocRuptures = sectionMessage('Ruptures enregistrées par ville', sousTitre, 'Données indisponibles.');
        } else if (!topRupturesVilles.length) {
          blocRuptures = sectionMessage('Ruptures enregistrées par ville', sousTitre, 'Aucune rupture enregistrée sur cette période.');
        } else {
          blocRuptures = carteBarres(
            'Ruptures enregistrées par ville',
            `${sousTitre} — durée moyenne d'une rupture : ${formaterDureeMs(dureeMoyenneRuptureMs)}`,
            topRupturesVilles.map((v) => v.ville),
            topRupturesVilles.map((v) => v.total),
            'Ruptures',
            COULEURS.rouge,
            'Nombre de passages en rupture enregistrés dans offres_historique.');
        }

        const topMedsPrix = [...comptesSuiviMed.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([medId]) => medId);

        let blocPrixStock;
        if (erreurStock) {
          blocPrixStock = sectionMessage('Évolution moyenne des prix (médicaments suivis)', sousTitre, 'Données indisponibles.');
        } else if (!topMedsPrix.length) {
          blocPrixStock = sectionMessage('Évolution moyenne des prix (médicaments suivis)', sousTitre,
            'Aucune variation de prix enregistrée sur cette période.');
        } else {
          const palette = [COULEURS.vert, COULEURS.ocre, COULEURS.rouge];
          const datasetsPrix = topMedsPrix.map((medId, index) => {
            const parJour = prixParMedJour.get(medId);
            const medNom = medicamentParId.get(medId)?.nom ?? `Médicament #${medId}`;
            return {
              label: medNom,
              data: dates.map((d) => {
                const vals = parJour?.get(d);
                return vals?.length ? Math.round(moyenneDe(vals)) : null;
              }),
              borderColor: palette[index % palette.length],
              backgroundColor: palette[index % palette.length],
              spanGaps: true,
              tension: 0.25,
            };
          });
          blocPrixStock = carteCourbeMulti(
            'Évolution moyenne des prix (médicaments les plus suivis)',
            sousTitre,
            labels,
            datasetsPrix,
            'Moyenne journalière des prix relevés dans offres_historique.');
        }

        // --- 4. Réactivité des pharmacies (discussion_messages) ---
        const erreurReactivite = messages.error || pharmacies.error;
        const statsPharmacies = [];
        let delaiMoyenGlobalMs = null;

        if (!erreurReactivite) {
          const parDiscussion = new Map();
          for (const m of messages.data ?? []) {
            const discId = m.discussion_id ?? m.id_discussion;
            const disc = discId != null ? discussionParId.get(discId) : null;
            const idPharmacie = m.id_pharmacie ?? m.pharmacie_id ?? disc?.id_pharmacie ?? disc?.pharmacie_id;
            const ts = new Date(m.created_at ?? m.cree_le).getTime();
            const role = roleMessage(m);
            if (idPharmacie == null || !Number.isFinite(ts) || !role) continue;
            const cle = discId != null ? `d:${discId}` : `p:${idPharmacie}`;
            let groupe = parDiscussion.get(cle);
            if (!groupe) {
              groupe = { idPharmacie, msgs: [] };
              parDiscussion.set(cle, groupe);
            }
            groupe.msgs.push({ ts, role });
          }

          const aggPharmacie = new Map();
          const tousDelais = [];
          for (const { idPharmacie, msgs } of parDiscussion.values()) {
            msgs.sort((a, b) => a.ts - b.ts);
            let aMessageClient = false;
            let aReponsePharmacie = false;
            let attenteDebut = null;
            const delaisDiscussion = [];

            for (const msgItem of msgs) {
              if (msgItem.role === 'client') {
                aMessageClient = true;
                if (attenteDebut == null) attenteDebut = msgItem.ts;
              } else if (msgItem.role === 'pharmacie' && attenteDebut != null) {
                aReponsePharmacie = true;
                const delta = msgItem.ts - attenteDebut;
                if (delta >= 0) {
                  delaisDiscussion.push(delta);
                  tousDelais.push(delta);
                }
                attenteDebut = null;
              }
            }

            if (!aMessageClient) continue;
            const entry = aggPharmacie.get(idPharmacie) ?? {
              idPharmacie,
              discussions: 0,
              sansReponse: 0,
              delais: [],
            };
            entry.discussions += 1;
            if (!aReponsePharmacie) entry.sansReponse += 1;
            entry.delais.push(...delaisDiscussion);
            aggPharmacie.set(idPharmacie, entry);
          }

          delaiMoyenGlobalMs = moyenneDe(tousDelais);
          for (const entry of aggPharmacie.values()) {
            const p = pharmacieParId.get(entry.idPharmacie);
            const tempsMoyenMs = moyenneDe(entry.delais);
            const tauxSansReponse = (entry.sansReponse * 100) / entry.discussions;
            statsPharmacies.push({
              nom: p?.nom ?? `Pharmacie #${entry.idPharmacie}`,
              ville: nomVille(p?.ville),
              discussions: entry.discussions,
              sansReponse: entry.sansReponse,
              tauxSansReponse,
              tempsMoyenMs,
            });
          }

          // Les moins réactives en premier : sans réponse / temps moyen le plus long en tête.
          statsPharmacies.sort((a, b) => {
            const ta = a.tempsMoyenMs ?? Infinity;
            const tb = b.tempsMoyenMs ?? Infinity;
            if (ta !== tb) return tb - ta;
            if (a.tauxSansReponse !== b.tauxSansReponse) return b.tauxSansReponse - a.tauxSansReponse;
            return b.discussions - a.discussions || a.nom.localeCompare(b.nom, 'fr');
          });
        }

        if (erreurReactivite) {
          zoneReactivite.replaceChildren(sectionMessage('Réactivité des pharmacies', sousTitre, 'Données indisponibles.'));
        } else if (!statsPharmacies.length) {
          zoneReactivite.replaceChildren(sectionMessage('Réactivité des pharmacies', sousTitre,
            'Aucune discussion client enregistrée sur cette période.'));
        } else {
          zoneReactivite.replaceChildren(sectionLarge('Réactivité des pharmacies (les moins réactives en premier)',
            el('p', { class: 'sous-titre' }, sousTitre),
            el('table', { class: 'plate' },
              enteteTableau(['Pharmacie', 'Ville', 'Discussions', 'Temps de réponse moyen', 'Sans réponse']),
              el('tbody', {}, ...statsPharmacies.map((s) => el('tr', {},
                el('td', {}, s.nom),
                el('td', {}, s.ville),
                el('td', {}, nombre(s.discussions)),
                el('td', {}, s.tempsMoyenMs == null ? el('span', { class: 'b er' }, 'Aucune réponse') : formaterDureeMs(s.tempsMoyenMs)),
                el('td', {}, pourcent(s.tauxSansReponse))))))));
        }

        // --- Chiffres clés & assemblage ---
        indicateurs.replaceChildren(
          carteIndicateur(villeChoisie ? `Consultations (${villeChoisie})` : 'Consultations totales',
            erreurDemande ? '—' : nombre(nbConsultationsFiltrees)),
          carteIndicateur('Demandes non couvertes',
            erreurNonCouverte ? '—' : nombre(demandesNonCouvertes.length)),
          carteIndicateur('Ruptures enregistrées',
            erreurStock ? '—' : nombre(totalRupturesPeriode)),
          carteIndicateur('Durée moyenne de rupture',
            erreurStock ? '—' : formaterDureeMs(dureeMoyenneRuptureMs)),
          carteIndicateur('Temps de réponse moyen',
            erreurReactivite ? '—' : formaterDureeMs(delaiMoyenGlobalMs)));

        graphiques.replaceChildren(
          el('p', { class: 'sous-titre' }, sousTitre),
          blocDemande,
          blocRuptures,
          blocPrixStock);
      }

      async function charger() {
        const courante = ++jeton;
        detruireGraphiques();
        chargement.textContent = 'Chargement des indicateurs…';
        erreurs.replaceChildren();
        indicateurs.replaceChildren();
        graphiques.replaceChildren();
        zoneNonCouverte.replaceChildren();
        zoneReactivite.replaceChildren();

        const jours = Number(periode.value);
        const aujourdHui = isoJour(dateDouala());
        const debutDate = decalerJour(aujourdHui, 1 - jours);
        const finDate = decalerJour(aujourdHui, 1);
        const debut = debutDouala(debutDate);
        const fin = debutDouala(finDate);
        const dates = Array.from({ length: jours }, (_, index) => decalerJour(debutDate, index));
        const labels = dates.map((date) => etiquetteAxe.format(new Date(`${date}T00:00:00Z`)));

        const [pharmacies, medicaments, offres, consultations, historique, messages, discussions] = await Promise.all([
          chargerToutesLignes('pharmacies', 'id, nom, ville, statut, visible'),
          chargerToutesLignes('medicaments', 'id, nom'),
          chargerToutesLignes('offres', 'id, id_pharmacie, id_medicament, disponibilite, prix'),
          chargerLignesPeriode('consultations', 'id, id_pharmacie, id_medicament, created_at', debut, fin),
          chargerLignesPeriode('offres_historique', '*', debut, fin),
          chargerLignesPeriode('discussion_messages', '*', debut, fin),
          chargerToutesLignes('discussions', '*'),
        ]);
        if (courante !== jeton || gen !== generation) return;

        chargement.textContent = '';
        const messagesErreur = [];
        if (pharmacies.error) messagesErreur.push('Impossible de charger les pharmacies : ' + pharmacies.error.message);
        if (medicaments.error) messagesErreur.push('Impossible de charger les médicaments : ' + medicaments.error.message);
        if (offres.error) messagesErreur.push('Impossible de charger les offres : ' + offres.error.message);
        if (consultations.error) messagesErreur.push('Impossible de charger les consultations : ' + consultations.error.message);
        if (historique.error) messagesErreur.push('Impossible de charger l\'historique des offres (offres_historique) : ' + historique.error.message);
        if (messages.error) {
          messagesErreur.push('Impossible de charger discussion_messages. Vérifiez la politique RLS superadmin_lecture : ' + messages.error.message);
        }
        erreurs.replaceChildren(...messagesErreur.map((m) => el('p', {}, m)));

        if (!pharmacies.error) {
          const precedente = villeSelect.value;
          const villesDistinctes = [...new Set((pharmacies.data ?? [])
            .map((p) => String(p.ville ?? '').trim())
            .filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' }));
          villeSelect.replaceChildren(
            el('option', { value: '' }, 'Toutes les villes'),
            ...villesDistinctes.map((v) => el('option', { value: v }, v)));
          if (precedente && villesDistinctes.includes(precedente)) villeSelect.value = precedente;
        }

        cache = {
          debutDate, finDate, dates, labels,
          pharmacies, medicaments, offres, consultations, historique, messages, discussions,
        };
        afficher();
      }

      zone.append(
        el('div', { class: 'bar' },
          el('label', {}, 'Période', periode),
          el('label', {}, 'Ville', villeSelect)),
        chargement,
        erreurs,
        indicateurs,
        graphiques,
        zoneNonCouverte,
        zoneReactivite);
      charger();
    }

    const onglets = {
      demande: ['Demande', ongletDemande],
      prix: ['Prix', ongletPrix],
      territoire: ['Territoire', ongletTerritoire],
      abonnements: ['Abonnements', ongletAbonnements],
      utilisateurs: ['Utilisateurs', ongletUtilisateurs],
      marche: ['Marché', ongletMarche],
    };
    const boutons = {};

    function ouvrir(cle) {
      generation += 1;   // invalide les chargements de l'onglet quitté
      detruireGraphiques();
      msg.replaceChildren();
      for (const [k, b] of Object.entries(boutons)) {
        b.classList.toggle('on', k === cle);
        b.setAttribute('aria-selected', k === cle ? 'true' : 'false');
      }
      zone.setAttribute('aria-labelledby', 'analyse-' + cle);
      zone.replaceChildren();
      onglets[cle][1]();
    }

    for (const [cle, [libelle]] of Object.entries(onglets)) {
      boutons[cle] = el('button', {
        id: 'analyse-' + cle,
        class: 'onglet',
        role: 'tab',
        type: 'button',
        'aria-controls': 'analyse-panneau',
        'aria-selected': 'false',
        onclick: () => ouvrir(cle),
      }, libelle);
      barreOnglets.append(boutons[cle]);
    }

    content.replaceChildren(
      el('div', { class: 'top' }, el('h1', {}, 'Analyses')),
      barreOnglets,
      msg,
      zone);
    ouvrir('demande');
  }

  // ---------- Écran Messages ----------
  function vueMessages(content) {
    const DELAI_EDITION_MS = 15 * 60 * 1000;
    const COLONNES_MESSAGE = 'id, conversation_id, auteur_id, auteur_role, contenu, cree_le, lu_le, modifie_le, supprime_le';

    let rows = [];
    let pharmacies = new Map();
    let idActive = null;
    let adminUserId = null;
    let messages = [];
    let ids = new Set();
    let tampon = [];
    let generation = 0;
    let chargementFil = false;
    let envoi = false;
    let messageEnEdition = null;
    let menuOuvertId = null;
    let alerteVisible = false;
    let minuteurEdition = null;
    let canal = null;
    let active = true;

    const msg = el('p', { class: 'msg' });
    const erreurTempsReel = el('div', { class: 'msg temps-reel', hidden: '' });
    const recherche = el('input', { placeholder: 'Nom de pharmacie', oninput: dessinerListe });
    const filtre = el('input', { type: 'checkbox', onchange: dessinerListe });
    const conversationsBox = el('div', { class: 'conversations' });
    const entete = el('div', { class: 'messages-entete' });
    const bandeauAlerte = el('div', { class: 'alerte-fil', hidden: '', role: 'status' });
    const fil = el('div', { class: 'messages-thread' });
    const erreurFil = el('p', { class: 'msg' });
    const bandeauEdition = el('div', { class: 'composeur-edition', hidden: '' });
    const saisie = el('textarea', {
      maxlength: '2000', rows: '2', placeholder: 'Écrire un message…',
      'aria-label': 'Message à envoyer',
    });
    const compteur = el('span', { class: 'compteur' }, '0 / 2000');
    const boutonEnvoyer = el('button', { class: 'btn pri', type: 'submit', disabled: '' }, 'Envoyer');
    const composeur = el('form', {
      class: 'composeur', hidden: '',
      onsubmit: (e) => { e.preventDefault(); envoyer(); },
    }, bandeauEdition, saisie, el('div', { class: 'composeur-actions' }, compteur, boutonEnvoyer));

    const choixPharmacie = el('select', { 'aria-label': 'Pharmacie' });
    const zoneNouvelle = el('div', { class: 'bar', hidden: '' },
      el('label', {}, 'Pharmacie', choixPharmacie),
      el('button', { class: 'btn pri', type: 'button', onclick: ouvrirNouvelle }, 'Ouvrir la conversation'));

    const conversationCourante = () => rows.find((r) => r.id === idActive) ?? null;

    function traduireErreurMessage(error, action) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return 'Aucune connexion Internet. Vérifiez votre réseau et réessayez.';
      }
      const brut = String(error?.message ?? '');
      if (/failed to fetch|networkerror|load failed|network request failed/i.test(brut)) {
        return 'Aucune connexion Internet. Vérifiez votre réseau et réessayez.';
      }
      if (/15 minutes|délai/i.test(brut)) {
        return 'Le délai de 15 minutes pour modifier ou supprimer ce message est dépassé.';
      }
      if (/supprimé/i.test(brut)) {
        return 'Ce message a déjà été supprimé.';
      }
      if (/ne peut pas être vide/i.test(brut)) {
        return 'Le message ne peut pas être vide.';
      }
      if (/propres messages|row-level security|PGRST116|0 rows/i.test(brut)) {
        return 'Vous ne pouvez modifier ou supprimer que vos propres messages.';
      }
      return `${action} refusée : ${brut || 'erreur inconnue'}`;
    }

    function estModifiable(m) {
      if (!m || m.auteur_role !== 'admin' || m.supprime_le) return false;
      if (adminUserId && m.auteur_id && m.auteur_id !== adminUserId) return false;
      const creeLe = new Date(m.cree_le).getTime();
      if (!Number.isFinite(creeLe)) return false;
      return Date.now() < creeLe + DELAI_EDITION_MS;
    }

    function planifierExpirationEdition() {
      if (minuteurEdition) {
        clearTimeout(minuteurEdition);
        minuteurEdition = null;
      }
      const maintenant = Date.now();
      const echeances = messages
        .filter((m) => m.auteur_role === 'admin' && !m.supprime_le)
        .map((m) => new Date(m.cree_le).getTime() + DELAI_EDITION_MS)
        .filter((t) => Number.isFinite(t) && t > maintenant);
      if (!echeances.length) return;
      const prochain = Math.min(...echeances) - maintenant + 50;
      minuteurEdition = setTimeout(() => {
        if (!active) return;
        if (messageEnEdition && !estModifiable(messageEnEdition)) {
          annulerEdition();
        }
        menuOuvertId = null;
        dessinerFil(false);
      }, prochain);
    }

    function majBandeauAlerte() {
      bandeauAlerte.hidden = !alerteVisible;
      if (!alerteVisible) {
        bandeauAlerte.replaceChildren();
        return;
      }
      bandeauAlerte.replaceChildren(
        el('span', {}, 'Un message de la pharmacie a été modifié ou supprimé depuis votre dernière lecture.'),
        el('button', {
          class: 'btn',
          type: 'button',
          onclick: () => {
            alerteVisible = false;
            majBandeauAlerte();
            dessinerFil(false);
          },
        }, 'Fermer')
      );
    }

    function majBandeauEdition() {
      bandeauEdition.hidden = !messageEnEdition;
      if (!messageEnEdition) {
        bandeauEdition.replaceChildren();
        boutonEnvoyer.textContent = 'Envoyer';
        saisie.placeholder = 'Écrire un message…';
        return;
      }
      bandeauEdition.replaceChildren(
        el('span', {}, 'Modification du message en cours'),
        el('button', { class: 'btn', type: 'button', onclick: annulerEdition }, 'Annuler')
      );
      boutonEnvoyer.textContent = 'Enregistrer';
      saisie.placeholder = 'Modifier le message…';
    }

    function demarrerEdition(m) {
      menuOuvertId = null;
      messageEnEdition = m;
      saisie.value = m.contenu ?? '';
      msg.textContent = '';
      majBandeauEdition();
      majCompteur();
      dessinerFil(false);
      saisie.focus();
    }

    function annulerEdition() {
      messageEnEdition = null;
      saisie.value = '';
      majBandeauEdition();
      majCompteur();
      dessinerFil(false);
    }

    const fermerMenuDocument = () => {
      if (menuOuvertId == null) return;
      menuOuvertId = null;
      dessinerFil(false);
    };
    document.addEventListener('click', fermerMenuDocument);

    // Horodatages affichés à l'heure de Douala, comme les regroupements calculés en base.
    function heure(valeur) {
      if (!valeur) return '—';
      const d = new Date(valeur);
      if (Number.isNaN(d.getTime())) return '—';
      return d.toLocaleString('fr-FR', {
        timeZone: 'Africa/Douala', day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit',
      });
    }

    function etiquetteListe(valeur) {
      if (!valeur) return 'Nouvelle';
      const d = new Date(valeur);
      if (Number.isNaN(d.getTime())) return '—';
      const jour = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(d);
      if (jour === isoJour(dateDouala())) {
        return d.toLocaleTimeString('fr-FR', { timeZone: 'Africa/Douala', hour: '2-digit', minute: '2-digit' });
      }
      return d.toLocaleDateString('fr-FR', { timeZone: 'Africa/Douala', day: '2-digit', month: '2-digit' });
    }

    function majCompteur() {
      compteur.textContent = `${saisie.value.length} / 2000`;
      const texte = saisie.value.trim();
      const inchange = Boolean(messageEnEdition && texte === String(messageEnEdition.contenu ?? '').trim());
      boutonEnvoyer.disabled = envoi || texte === '' || inchange;
    }

    function dessinerListe() {
      const q = recherche.value.trim().toLowerCase();
      const affichees = rows.filter((c) =>
        (!q || (c.nom ?? '').toLowerCase().includes(q)) &&
        (!filtre.checked || Number(c.non_lus_admin) > 0 || Boolean(c.alerte_modification_admin)));
      if (!affichees.length) {
        conversationsBox.replaceChildren(el('p', { class: 'messages-vide' },
          rows.length ? 'Aucune conversation ne correspond.' : 'Aucune conversation.'));
        return;
      }
      conversationsBox.replaceChildren(...affichees.map((c) => {
        const nonLus = Number(c.non_lus_admin ?? 0);
        const aAlerte = Boolean(c.alerte_modification_admin);
        const apercu = c.dernier_extrait
          ? `${c.dernier_auteur_role === 'admin' ? 'Vous' : 'Pharmacie'} : ${c.dernier_extrait}`
          : 'Aucun message';
        return el('button', {
          class: 'conv' + (c.id === idActive ? ' on' : ''),
          type: 'button',
          onclick: () => ouvrirConversation(c),
        },
        el('span', { class: 'conv-titre' },
          el('span', { class: 'conv-nom' }, c.nom),
          nonLus > 0
            ? el('span', { class: 'point-non-lu', 'aria-label': `${nonLus} message${nonLus > 1 ? 's' : ''} non lu${nonLus > 1 ? 's' : ''}` })
            : null,
          aAlerte
            ? el('span', {
              class: 'badge-alerte',
              title: 'Un message a été modifié ou supprimé depuis votre dernière lecture',
              'aria-label': 'Un message a été modifié ou supprimé depuis votre dernière lecture',
            }, '✎')
            : null,
          el('span', { class: 'conv-date' }, etiquetteListe(c.dernier_message_at))),
        el('span', { class: 'conv-ville' }, c.ville || 'Ville non renseignée'),
        el('span', { class: 'conv-extrait' }, apercu));
      }));
    }

    function dessinerEntete(c) {
      if (!c) {
        entete.replaceChildren(el('h2', {}, 'Messages'));
        return;
      }
      entete.replaceChildren(
        el('h2', {}, c.nom),
        el('p', { class: 'info' }, c.ville || 'Ville non renseignée'),
        el('p', { class: 'info' }, 'Abonnement expire le : ' + etiquetteDateComplete(c.abonnement_expire_le)));
    }

    function dessinerFil(defiler = true) {
      const c = conversationCourante();
      dessinerEntete(c);
      majBandeauAlerte();
      composeur.hidden = !c;
      if (!c) {
        fil.replaceChildren(el('p', { class: 'messages-vide' }, 'Sélectionne une conversation ou en ouvre une nouvelle.'));
        return;
      }
      if (!messages.length) {
        fil.replaceChildren(el('p', { class: 'messages-vide' }, 'Aucun message. Écris le premier.'));
        return;
      }
      fil.replaceChildren(...messages.map((m) => {
        const estSupprime = Boolean(m.supprime_le);
        const estModifie = Boolean(m.modifie_le) && !estSupprime;
        const peutGerer = estModifiable(m);
        const enEdition = messageEnEdition?.id === m.id;
        const signale = m.auteur_role === 'pharmacie' && alerteVisible && (estModifie || estSupprime);
        const classes = [
          'message',
          m.auteur_role === 'admin' ? 'message--admin' : 'message--pharmacie',
          estSupprime ? 'message--supprime' : '',
          enEdition ? 'message--edition' : '',
          signale ? 'message--alerte' : '',
        ].filter(Boolean).join(' ');

        const metaTexte = `${m.auteur_role === 'admin' ? 'Administration' : 'Pharmacie'} · ${heure(m.cree_le)}${estModifie ? ' · modifié' : ''}`;
        const menuWrap = peutGerer
          ? el('div', {
            class: 'message-menu-wrap',
            onclick: (e) => e.stopPropagation(),
          },
          el('button', {
            class: 'message-menu-btn',
            type: 'button',
            'aria-label': 'Options du message',
            'aria-expanded': String(menuOuvertId === m.id),
            onclick: () => {
              menuOuvertId = menuOuvertId === m.id ? null : m.id;
              dessinerFil(false);
            },
          }, '⋮'),
          menuOuvertId === m.id
            ? el('div', { class: 'message-menu', role: 'menu' },
              el('button', {
                type: 'button',
                role: 'menuitem',
                onclick: () => demarrerEdition(m),
              }, 'Modifier'),
              el('button', {
                type: 'button',
                role: 'menuitem',
                class: 'danger',
                onclick: () => supprimerMessage(m),
              }, 'Supprimer'))
            : null)
          : null;

        return el('div', { class: classes },
          el('div', { class: 'message-entete' },
            el('span', { class: 'message-meta' }, metaTexte),
            menuWrap),
          el('p', { class: 'message-texte' }, estSupprime ? 'Message supprimé' : m.contenu));
      }));
      planifierExpirationEdition();
      if (defiler) fil.scrollTop = fil.scrollHeight;
    }

    async function chargerFil(conv) {
      const gen = ++generation;
      chargementFil = true;
      tampon = [];
      messages = [];
      ids = new Set();
      erreurFil.className = 'msg';
      erreurFil.textContent = '';
      dessinerEntete(conv);
      composeur.hidden = false;
      fil.replaceChildren(el('p', { class: 'messages-vide' }, 'Chargement…'));

      const tous = [];
      for (let debut = 0; ; debut += 1000) {
        const { data, error } = await appeler(sb.from('messages')
          .select(COLONNES_MESSAGE)
          .eq('conversation_id', conv.id)
          .order('cree_le', { ascending: true })
          .order('id', { ascending: true })
          .range(debut, debut + 999));
        if (gen !== generation) return;
        if (error) {
          chargementFil = false;
          erreurFil.textContent = traduireErreurMessage(error, 'Lecture');
          fil.replaceChildren(el('p', { class: 'messages-vide' }, 'Fil indisponible.'));
          return;
        }
        tous.push(...(data ?? []));
        if (!data || data.length < 1000) break;
      }
      messages = tous;
      ids = new Set(messages.map((m) => m.id));
      for (const m of tampon) {
        const idx = messages.findIndex((x) => x.id === m.id);
        if (idx >= 0) {
          messages[idx] = { ...messages[idx], ...m };
        } else {
          ids.add(m.id);
          messages.push(m);
        }
      }
      tampon = [];
      chargementFil = false;
      messages.sort((a, b) => new Date(a.cree_le) - new Date(b.cree_le));
      dessinerFil(true);
      if (
        messages.some((m) => m.auteur_role === 'pharmacie' && m.lu_le == null)
        || Boolean(conv.alerte_modification_admin)
      ) {
        marquerLues(conv.id);
      }
    }

    function ajouterMessage(m, forcer = false) {
      if (ids.has(m.id)) return;
      const procheFin = fil.scrollHeight - fil.scrollTop - fil.clientHeight < 80;
      ids.add(m.id);
      messages.push(m);
      messages.sort((a, b) => new Date(a.cree_le) - new Date(b.cree_le));
      dessinerFil(forcer || procheFin);
    }

    function recevoirMessage(m) {
      if (!active || m.conversation_id !== idActive) return;
      if (chargementFil) {
        if (!tampon.some((x) => x.id === m.id)) tampon.push(m);
        return;
      }
      ajouterMessage(m);
      if (m.auteur_role === 'pharmacie') marquerLues(m.conversation_id);
    }

    function recevoirMiseAJourMessage(m) {
      if (!active || !m?.id || m.conversation_id !== idActive) return;
      if (chargementFil) {
        const idx = tampon.findIndex((x) => x.id === m.id);
        if (idx >= 0) tampon[idx] = { ...tampon[idx], ...m };
        else tampon.push(m);
        return;
      }
      const idx = messages.findIndex((x) => x.id === m.id);
      if (idx < 0) return;
      const precedent = messages[idx];
      const modifieParPharmacie = m.auteur_role === 'pharmacie' && (
        (m.supprime_le && !precedent.supprime_le)
        || (m.modifie_le && m.modifie_le !== precedent.modifie_le)
      );
      messages[idx] = {
        ...precedent,
        contenu: m.contenu,
        lu_le: m.lu_le,
        modifie_le: m.modifie_le,
        supprime_le: m.supprime_le,
      };
      if (messageEnEdition?.id === m.id && m.supprime_le) {
        messageEnEdition = null;
        saisie.value = '';
        majBandeauEdition();
        majCompteur();
      }
      if (modifieParPharmacie) {
        alerteVisible = true;
        marquerLues(m.conversation_id);
      }
      dessinerFil(false);
    }

    async function marquerLues(id) {
      const { error } = await appeler(sb.rpc('marquer_lues', { p_conversation_id: id }));
      if (!active) return;
      if (error) {
        msg.className = 'msg';
        msg.textContent = traduireErreurMessage(error, 'Marquage lu');
        return;
      }
      const c = rows.find((r) => r.id === id);
      if (c) {
        c.non_lus_admin = 0;
        c.alerte_modification_admin = false;
        dessinerListe();
      }
      chargerBadge();
    }

    async function ouvrirConversation(c) {
      idActive = c.id;
      alerteVisible = Boolean(c.alerte_modification_admin);
      messageEnEdition = null;
      menuOuvertId = null;
      msg.className = 'msg';
      msg.textContent = '';
      saisie.value = '';
      majBandeauEdition();
      majCompteur();
      dessinerListe();
      await Promise.all([
        chargerFil(c),
        (Number(c.non_lus_admin ?? 0) > 0 || Boolean(c.alerte_modification_admin))
          ? marquerLues(c.id)
          : Promise.resolve(),
      ]);
      saisie.focus();
    }

    async function supprimerMessage(m) {
      menuOuvertId = null;
      dessinerFil(false);
      if (envoi) return;
      if (!window.confirm('Supprimer ce message ? Il s’affichera comme « Message supprimé » pour les deux parties.')) {
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        msg.className = 'msg';
        msg.textContent = 'Aucune connexion Internet. Vérifiez votre réseau et réessayez.';
        return;
      }
      envoi = true;
      msg.className = 'msg';
      msg.textContent = '';
      const { data, error } = await appeler(sb.from('messages')
        .update({ supprime_le: new Date().toISOString() })
        .eq('conversation_id', m.conversation_id)
        .eq('id', m.id)
        .is('supprime_le', null)
        .select(COLONNES_MESSAGE)
        .single());
      envoi = false;
      if (error) {
        msg.textContent = traduireErreurMessage(error, 'Suppression');
        majCompteur();
        return;
      }
      if (messageEnEdition?.id === m.id) {
        messageEnEdition = null;
        saisie.value = '';
        majBandeauEdition();
      }
      if (data) {
        const idx = messages.findIndex((x) => x.id === data.id);
        if (idx >= 0) messages[idx] = data;
        dessinerFil(false);
      }
      majCompteur();
      await chargerConversations();
    }

    async function envoyer() {
      const c = conversationCourante();
      if (!c || envoi) return;
      const contenu = saisie.value.trim();
      if (!contenu) { saisie.focus(); return; }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        msg.className = 'msg';
        msg.textContent = 'Aucune connexion Internet. Vérifiez votre réseau et réessayez.';
        return;
      }

      if (messageEnEdition) {
        if (contenu === String(messageEnEdition.contenu ?? '').trim()) {
          annulerEdition();
          return;
        }
        envoi = true;
        boutonEnvoyer.disabled = true;
        msg.className = 'msg';
        msg.textContent = '';

        const { data, error } = await appeler(sb.from('messages')
          .update({ contenu, modifie_le: new Date().toISOString() })
          .eq('conversation_id', c.id)
          .eq('id', messageEnEdition.id)
          .is('supprime_le', null)
          .select(COLONNES_MESSAGE)
          .single());
        envoi = false;
        if (error) {
          msg.textContent = traduireErreurMessage(error, 'Modification');
          majCompteur();
          saisie.focus();
          return;
        }
        messageEnEdition = null;
        saisie.value = '';
        majBandeauEdition();
        majCompteur();
        if (data) {
          const idx = messages.findIndex((x) => x.id === data.id);
          if (idx >= 0) messages[idx] = data;
          dessinerFil(false);
        }
        await chargerConversations();
        saisie.focus();
        return;
      }

      envoi = true;
      boutonEnvoyer.disabled = true;
      msg.className = 'msg';
      msg.textContent = '';

      const { data, error } = await appeler(sb.from('messages')
        .insert({ conversation_id: c.id, contenu })
        .select(COLONNES_MESSAGE));
      envoi = false;
      if (error) {
        msg.textContent = traduireErreurMessage(error, 'Envoi');
        majCompteur();
        saisie.focus();
        return;
      }
      const ligne = Array.isArray(data) ? data[0] : data;
      saisie.value = '';
      majCompteur();
      if (ligne && ligne.conversation_id === idActive) ajouterMessage(ligne, true);
      await chargerConversations();
      saisie.focus();
    }

    async function chargerPharmacies() {
      const { data, error } = await appeler(sb.from('pharmacies')
        .select('id, nom, ville, abonnement_expire_le').order('nom'));
      if (!active) return false;
      if (error) {
        msg.className = 'msg';
        msg.textContent = traduireErreurMessage(error, 'Lecture');
        return false;
      }
      pharmacies = new Map((data ?? []).map((p) => [Number(p.id), p]));
      const options = [el('option', { value: '' }, 'Choisir une pharmacie')];
      for (const p of pharmacies.values()) {
        options.push(el('option', { value: String(p.id) },
          `${p.nom ?? 'Sans nom'} — ${p.ville || 'ville non renseignée'}`));
      }
      choixPharmacie.replaceChildren(...options);
      return true;
    }

    async function chargerConversations() {
      const { data, error } = await appeler(sb.from('conversations')
        .select('id, pharmacie_id, dernier_message_at, dernier_extrait, dernier_auteur_role, non_lus_admin, non_lus_pharmacie, alerte_modification_admin, cree_le')
        .order('dernier_message_at', { ascending: false, nullsFirst: false }));
      if (!active) return false;
      if (error) {
        msg.className = 'msg';
        msg.textContent = traduireErreurMessage(error, 'Lecture');
        return false;
      }
      rows = (data ?? []).map((c) => {
        const p = pharmacies.get(Number(c.pharmacie_id)) ?? {};
        return {
          ...c,
          nom: p.nom ?? `Pharmacie n°${c.pharmacie_id}`,
          ville: p.ville ?? '',
          abonnement_expire_le: p.abonnement_expire_le ?? null,
        };
      });
      if (idActive && !rows.some((r) => r.id === idActive)) {
        idActive = null;
        messages = [];
        ids = new Set();
        alerteVisible = false;
        dessinerFil(false);
      }
      dessinerListe();
      return true;
    }

    async function ouvrirNouvelle() {
      msg.className = 'msg';
      msg.textContent = '';
      const id = Number(choixPharmacie.value);
      if (!id) { msg.textContent = 'Choisis une pharmacie.'; return; }

      const { data, error } = await appeler(sb.rpc('ouvrir_conversation', { p_pharmacie_id: id }));
      if (error) { msg.textContent = traduireErreurMessage(error, 'Ouverture'); return; }
      if (!(await chargerConversations())) return;
      const conv = Array.isArray(data) ? data[0] : data;
      const cible = rows.find((r) => Number(r.pharmacie_id) === id) ??
        (conv?.id ? rows.find((r) => r.id === conv.id) : null);
      zoneNouvelle.hidden = true;
      choixPharmacie.value = '';
      if (cible) await ouvrirConversation(cible);
      else msg.textContent = 'Conversation ouverte, mais absente de la liste : utilise « Actualiser ».';
    }

    function abonner() {
      if (canal) {
        const ancien = canal;
        canal = null;
        sb.removeChannel(ancien);
      }
      erreurTempsReel.hidden = true;
      erreurTempsReel.replaceChildren();
      numeroCanal++;
      canal = sb.channel('ecran-messages-' + numeroCanal)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (p) => recevoirMessage(p.new))
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, (p) => recevoirMiseAJourMessage(p.new))
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'conversations' }, () => chargerConversations())
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'conversations' }, () => chargerConversations())
        .subscribe((statut) => {
          if (!active) return;
          if (statut === 'SUBSCRIBED') {
            erreurTempsReel.hidden = true;
            return;
          }
          if (statut !== 'CHANNEL_ERROR' && statut !== 'TIMED_OUT') return;
          erreurTempsReel.replaceChildren(
            el('span', {}, 'Mise à jour en temps réel interrompue : des messages peuvent manquer.'),
            el('button', { class: 'btn', type: 'button', onclick: actualiser }, 'Actualiser'));
          erreurTempsReel.hidden = false;
        });
    }

    async function actualiser() {
      erreurTempsReel.hidden = true;
      abonner();
      msg.textContent = '';
      await chargerConversations();
      const c = conversationCourante();
      if (c) await chargerFil(c);
    }

    saisie.addEventListener('input', majCompteur);
    saisie.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && messageEnEdition) {
        e.preventDefault();
        annulerEdition();
        return;
      }
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      envoyer();
    });

    arreterEcran = () => {
      active = false;
      generation++;
      chargementFil = false;
      tampon = [];
      document.removeEventListener('click', fermerMenuDocument);
      if (minuteurEdition) {
        clearTimeout(minuteurEdition);
        minuteurEdition = null;
      }
      if (canal) {
        const ancien = canal;
        canal = null;
        sb.removeChannel(ancien);
      }
    };

    content.replaceChildren(
      el('div', { class: 'top' },
        el('h1', {}, 'Messages'),
        el('button', {
          class: 'btn', type: 'button',
          onclick: () => {
            zoneNouvelle.hidden = !zoneNouvelle.hidden;
            if (!zoneNouvelle.hidden) choixPharmacie.focus();
          },
        }, 'Nouvelle conversation')),
      zoneNouvelle,
      erreurTempsReel,
      msg,
      el('div', { class: 'messages' },
        el('section', { class: 'card messages-liste' },
          el('div', { class: 'bar' },
            el('label', {}, 'Recherche', recherche),
            el('label', { class: 'case' }, filtre, 'Non lus')),
          conversationsBox),
        el('section', { class: 'card messages-panneau' },
          entete,
          bandeauAlerte,
          fil,
          erreurFil,
          composeur)));

    dessinerFil(false);
    abonner();
    (async () => {
      const { data: userData } = await appeler(sb.auth.getUser());
      if (!active) return;
      adminUserId = userData?.user?.id ?? null;
      if (!(await chargerPharmacies())) return;
      await chargerConversations();
    })();
  }

  // ---------- Écran Journal d'audit ----------
  function vueAudit(content) {
    const msg = el('p', { class: 'msg' });
    const LIB = { INSERT: ['Création', 'ok'], UPDATE: ['Modification', 'wa'], DELETE: ['Suppression', 'er'] };
    const tableSel = el('select', { onchange: charger },
      el('option', { value: '' }, 'Toutes'),
      ...TABLES_AUDIT.map(([val, lib]) => el('option', { value: val }, lib)));
    const actionSel = el('select', { onchange: charger }, el('option', { value: '' }, 'Toutes'),
      ...Object.entries(LIB).map(([k, [l]]) => el('option', { value: k }, l)));
    const dateDebut = el('input', { type: 'date', 'aria-label': 'Date de début', onchange: charger });
    const dateFin = el('input', { type: 'date', 'aria-label': 'Date de fin', onchange: charger });
    const btnResetDates = el('button', {
      class: 'btn',
      type: 'button',
      hidden: '',
      onclick: () => {
        dateDebut.value = '';
        dateFin.value = '';
        charger();
      },
    }, 'Réinitialiser dates');

    function appliquerRaccourciJours(nbJours) {
      const fin = new Date();
      const debut = new Date(fin.getFullYear(), fin.getMonth(), fin.getDate() - (nbJours - 1));
      dateDebut.value = isoJour(debut);
      dateFin.value = isoJour(fin);
      charger();
    }

    const tbody = el('tbody');

    // Pour une modification, on montre seulement ce qui a changé : champ : avant → après.
    function resume(l) {
      const d = l.details ?? {};
      if (l.action !== 'UPDATE') return JSON.stringify(d, null, 2);
      const ch = Object.keys(d.apres ?? {}).filter((k) => JSON.stringify(d.avant?.[k]) !== JSON.stringify(d.apres[k]));
      return ch.length ? ch.map((k) => `${k} : ${JSON.stringify(d.avant?.[k])} → ${JSON.stringify(d.apres[k])}`).join('\n') : 'Aucun champ modifié';
    }

    function lignes(l) {
      const [lib, cl] = LIB[l.action] ?? [l.action, 'wa'];
      const det = el('tr', { class: 'det', hidden: '' }, el('td', { colspan: '6' }, el('pre', { class: 'pre' }, resume(l))));
      const main = el('tr', {},
        el('td', {}, new Date(l.created_at).toLocaleString('fr-FR')),
        el('td', {}, l.actor_email ?? '—'),
        el('td', {}, el('span', { class: 'b ' + cl }, lib)),
        el('td', {}, LIB_TABLE_AUDIT[l.table_name] ?? l.table_name ?? '—'),
        el('td', {}, l.row_id ?? '—'),
        el('td', {}, el('button', { class: 'btn', onclick: () => { det.hidden = !det.hidden; } }, 'Détails')));
      return [main, det];
    }

    async function charger() {
      msg.textContent = '';
      btnResetDates.hidden = !dateDebut.value && !dateFin.value;
      let q = sb.from('audit_log').select('*').order('created_at', { ascending: false }).limit(200);
      if (tableSel.value) q = q.eq('table_name', tableSel.value);
      if (actionSel.value) q = q.eq('action', actionSel.value);
      if (dateDebut.value) q = q.gte('created_at', new Date(`${dateDebut.value}T00:00:00`).toISOString());
      if (dateFin.value) q = q.lte('created_at', new Date(`${dateFin.value}T23:59:59.999`).toISOString());
      const { data, error } = await q;
      if (error) { msg.textContent = 'Lecture refusée : ' + error.message; return; }
      tbody.replaceChildren(...data.flatMap(lignes));
      if (!data.length) msg.textContent = 'Aucune action enregistrée.';
    }

    content.replaceChildren(
      el('div', { class: 'top toolbar' }, el('h1', {}, 'Journal d\'audit'), el('button', { class: 'btn', type: 'button', onclick: charger }, 'Actualiser')),
      el('div', { class: 'filter-bar' },
        el('label', {}, 'Table', tableSel),
        el('label', {}, 'Action', actionSel),
        el('label', {}, 'Du', dateDebut),
        el('label', {}, 'Au', dateFin),
        el('div', { class: 'action-group' },
          el('button', { class: 'btn', type: 'button', onclick: () => appliquerRaccourciJours(1) }, 'Aujourd\'hui'),
          el('button', { class: 'btn', type: 'button', onclick: () => appliquerRaccourciJours(7) }, '7 derniers jours'),
          el('button', { class: 'btn', type: 'button', onclick: () => appliquerRaccourciJours(30) }, '30 derniers jours'),
          btnResetDates)),
      msg,
      el('section', { class: 'card sc' }, el('table', {},
        el('thead', {}, el('tr', {}, ...['Date', 'Acteur', 'Action', 'Table', 'Ligne n°', ''].map((h) => el('th', {}, h)))),
        tbody)));
    charger();
  }

  // ---------- Écran Diagnostic de compte ----------
  function vueDiagnosticCompte(content, aller, options) {
    let jeton = 0;
    let actif = true;
    arreterEcran = () => { actif = false; };

    const champ = el('input', {
      placeholder: 'E-mail ou téléphone',
      'aria-label': 'Rechercher un compte par e-mail ou téléphone',
    });
    const msg = el('div', { class: 'msg', role: 'alert' });
    const statut = el('p', { class: 'info', role: 'status' });
    const zoneListe = el('div', { class: 'section-gap' });
    const zoneDetail = el('div', { class: 'section-gap' });
    let compteSelectionneCle = null;
    const cleDeCompte = (c) => c?.auth_id ?? c?.email ?? c?.auth_email ?? c?.profil_id ?? null;

    const formaterDateHeure = (v) => (v ? new Date(v).toLocaleString('fr-FR') : '—');
    const formaterDate = (v) => {
      if (!v) return '—';
      const d = dateDeIso(v);
      return d ? d.toLocaleDateString('fr-FR') : new Date(v).toLocaleDateString('fr-FR');
    };

    function determinerTypeProfil(c) {
      const brut = String(c.type_profil ?? c.profil_type ?? c.type ?? c.role ?? '').trim().toLowerCase();
      if (brut.includes('aucun')) return 'Aucun profil métier trouvé';
      if (brut.includes('pharm') || c.pharmacie_id != null || c.id_pharmacie != null || c.pharmacie_nom != null) {
        return 'Pharmacie';
      }
      if (brut.includes('client') || brut.includes('util') || c.utilisateur_id != null || c.id_utilisateur != null || c.client_nom != null) {
        return 'Client';
      }
      return 'Aucun profil métier trouvé';
    }

    function badgeProfil(type) {
      if (type === 'Pharmacie') return el('span', { class: 'b ok' }, 'Pharmacie');
      if (type === 'Client') return el('span', { class: 'b ok' }, 'Client');
      return el('span', { class: 'b er' }, 'Aucun profil métier trouvé');
    }

    function badgeStatutPharmacie(s) {
      const val = String(s ?? '').trim().toLowerCase();
      if (val === 'actif') return el('span', { class: 'b ok' }, s);
      if (val === 'en_attente') return el('span', { class: 'b wa' }, 'En attente');
      if (!val) return el('span', { class: 'b wa' }, 'Non renseigné');
      return el('span', { class: 'b er' }, s);
    }

    function ligneInfo(libelle, valeur) {
      return el('tr', {},
        el('th', {}, libelle),
        el('td', {}, valeur));
    }

    function afficherDetail(c) {
      compteSelectionneCle = cleDeCompte(c);
      const email = c.email ?? c.auth_email ?? '—';
      const creeLe = formaterDateHeure(c.compte_cree_le ?? c.created_at ?? c.date_creation ?? c.cree_le);
      const emailConfirme = Boolean(c.email_confirme ?? c.email_confirmed_at ?? c.confirmed_at);
      const derniereConnexion = c.derniere_connexion_le ?? c.last_sign_in_at ?? c.derniere_connexion;
      const typeProfil = determinerTypeProfil(c);

      const lignesCompte = [
        ligneInfo('E-mail', email),
        ligneInfo('Création du compte', creeLe),
        ligneInfo('Statut e-mail', el('span', { class: emailConfirme ? 'b ok' : 'b wa' },
          emailConfirme ? 'E-mail confirmé' : 'E-mail non confirmé')),
        ligneInfo('Dernière connexion', derniereConnexion ? formaterDateHeure(derniereConnexion) : 'Jamais connecté'),
        ligneInfo('Type de profil', badgeProfil(typeProfil)),
      ];

      const blocsMetier = [];
      if (typeProfil === 'Aucun profil métier trouvé') {
        blocsMetier.push(
          el('p', { class: 'msg', role: 'alert' },
            'Anomalie détectée : ce compte d\'authentification n\'est rattaché à aucun profil Pharmacie ni Client.'));
      } else if (typeProfil === 'Pharmacie') {
        const nomPharmacie = c.profil_nom ?? c.pharmacie_nom ?? c.nom_pharmacie ?? c.nom ?? '—';
        const statutPharmacie = c.profil_statut ?? c.pharmacie_statut ?? c.statut;
        const visibleVal = c.profil_visible ?? c.pharmacie_visible ?? c.visible;
        const visibleTexte = visibleVal === true ? 'Oui' : visibleVal === false ? 'Non' : '—';
        const expireRaw = c.profil_abonnement_expire_le ?? c.abonnement_expire_le ?? c.pharmacie_abonnement_expire_le;
        const aujourdhuiIso = isoJour(dateDouala());
        const expireIso = expireRaw ? String(expireRaw).slice(0, 10) : null;
        const estExpire = Boolean(expireIso && expireIso < aujourdhuiIso);
        const telephone = c.profil_telephone ?? c.pharmacie_telephone ?? c.telephone ?? c.phone ?? '—';
        const pharmacieId = c.profil_id ?? c.pharmacie_id ?? c.id_pharmacie;

        blocsMetier.push(
          el('h3', {}, 'Profil Pharmacie'),
          el('table', { class: 'plate' },
            el('tbody', {},
              ligneInfo('Nom', nomPharmacie),
              ligneInfo('Statut', badgeStatutPharmacie(statutPharmacie)),
              ligneInfo('Visible', visibleTexte),
              ligneInfo('Expiration de l\'abonnement', expireRaw
                ? (estExpire
                  ? el('span', { class: 'b er' }, `${formaterDate(expireRaw)} (expiré)`)
                  : formaterDate(expireRaw))
                : '—'),
              ligneInfo('Téléphone', telephone))),
          pharmacieId != null
            ? el('div', { class: 'bar' },
                el('button', {
                  class: 'btn pri',
                  type: 'button',
                  onclick: () => aller('Fiche pharmacie', { pharmacieId, retour: 'Diagnostic de compte' }),
                }, 'Voir la fiche complète'))
            : null);
      } else if (typeProfil === 'Client') {
        const nomComplet = c.profil_nom
          ?? c.nom_complet
          ?? ([c.prenom ?? c.client_prenom, c.nom ?? c.client_nom].filter(Boolean).join(' ') || c.client_nom || '—');
        const utilisateurId = c.profil_id ?? c.utilisateur_id ?? c.id_utilisateur;
        blocsMetier.push(
          el('h3', {}, 'Profil Client'),
          el('table', { class: 'plate' },
            el('tbody', {},
              ligneInfo('Nom complet', nomComplet))),
          utilisateurId != null
            ? el('div', { class: 'bar' },
                el('button', {
                  class: 'btn pri',
                  type: 'button',
                  onclick: () => aller('Activité utilisateur', { utilisateurId, nom: nomComplet, email }),
                }, 'Activité'))
            : null);
      }

      zoneDetail.replaceChildren(
        el('section', { class: 'card carte-graphique' },
          el('h2', {}, `Détail du compte : ${email}`),
          el('table', { class: 'plate' }, el('tbody', {}, ...lignesCompte)),
          ...blocsMetier));
    }

    let derniersResultats = [];
    let filtreProfil = 'tous';
    let minuteurRecherche = null;

    const FILTRES_PROFIL = [
      ['tous', 'Tous'],
      ['Pharmacie', 'Pharmacies'],
      ['Client', 'Clients'],
      ['Aucun profil métier trouvé', 'Sans profil'],
    ];
    const boutonsFiltreProfil = {};
    const barreFiltresProfil = el('div', { class: 'filter-bar' },
      ...FILTRES_PROFIL.map(([cle, libelle]) => {
        const b = el('button', {
          class: 'btn' + (cle === filtreProfil ? ' pri' : ''),
          type: 'button',
          onclick: () => {
            filtreProfil = cle;
            for (const [k, btn] of Object.entries(boutonsFiltreProfil)) {
              btn.className = 'btn' + (k === filtreProfil ? ' pri' : '');
            }
            afficherListe(derniersResultats);
          },
        }, libelle);
        boutonsFiltreProfil[cle] = b;
        return b;
      }));

    function afficherListe(comptes) {
      const filtres = comptes.filter((c) => filtreProfil === 'tous' || determinerTypeProfil(c) === filtreProfil);
      if (!filtres.length) {
        zoneListe.replaceChildren(
          barreFiltresProfil,
          el('section', { class: 'card' },
            el('p', { class: 'info' }, 'Aucun compte ne correspond à ce filtre.')));
        return;
      }

      const lignes = filtres.map((c, index) => {
        const nom = c.profil_nom
          ?? c.nom_complet
          ?? c.pharmacie_nom
          ?? c.nom_pharmacie
          ?? ([c.prenom ?? c.client_prenom, c.nom ?? c.client_nom].filter(Boolean).join(' ') || null);
        const libelle = nom ? `${nom} (${c.email ?? c.auth_email ?? '—'})` : (c.email ?? c.auth_email ?? '—');
        const typeProfil = determinerTypeProfil(c);
        const tr = el('tr', {
          class: 'ligne-cliquable',
          tabindex: '0',
          onclick: () => {
            for (const row of zoneListe.querySelectorAll('tr.ligne-cliquable')) row.classList.remove('on');
            tr.classList.add('on');
            afficherDetail(c);
          },
          onkeydown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              tr.click();
            }
          },
        },
        el('td', {}, libelle),
        el('td', {}, badgeProfil(typeProfil)));
        if (index === 0) tr.dataset.premier = '1';
        return tr;
      });

      zoneListe.replaceChildren(
        barreFiltresProfil,
        el('section', { class: 'card sc' },
          el('h2', {}, champ.value.trim()
            ? `${filtres.length} compte(s) correspondant(s)`
            : `${filtres.length} dernier(s) compte(s) inscrit(s)`),
          el('p', { class: 'info' }, 'Clique sur un compte pour afficher son diagnostic complet.'),
          el('table', { class: 'plate' },
            enteteTableau(['Compte', 'Type de profil']),
            el('tbody', {}, ...lignes))));
    }

    async function rechercher(e, conserverSelection = false) {
      if (e) e.preventDefault();
      if (!conserverSelection) compteSelectionneCle = null;
      const clePrecedente = conserverSelection ? compteSelectionneCle : null;
      const texte = champ.value.trim();
      msg.replaceChildren();
      zoneListe.replaceChildren();
      zoneDetail.replaceChildren();

      const courante = ++jeton;
      statut.textContent = conserverSelection
        ? 'Actualisation en cours…'
        : (texte ? 'Recherche en cours…' : 'Chargement des 30 derniers comptes…');
      const { data, error } = await appeler(sb.rpc('get_diagnostic_comptes', { p_recherche: texte }));
      if (!actif || courante !== jeton) return;

      statut.textContent = '';
      if (error) {
        derniersResultats = [];
        msg.textContent = 'Impossible d\'effectuer le diagnostic : ' + (error.message ?? 'erreur inconnue');
        return;
      }

      derniersResultats = data ?? [];
      if (!derniersResultats.length) {
        statut.textContent = 'Aucun compte trouvé pour cette recherche.';
        return;
      }

      if (texte && derniersResultats.length === 1) {
        afficherDetail(derniersResultats[0]);
      } else {
        afficherListe(derniersResultats);
        if (clePrecedente != null) {
          const idx = derniersResultats.findIndex((c) => cleDeCompte(c) === clePrecedente);
          if (idx >= 0) {
            const lignes = zoneListe.querySelectorAll('tr.ligne-cliquable');
            if (lignes[idx]) lignes[idx].classList.add('on');
            afficherDetail(derniersResultats[idx]);
          }
        }
      }
    }

    champ.addEventListener('input', () => {
      clearTimeout(minuteurRecherche);
      const val = champ.value.trim();
      if (val.length === 0 || val.length >= 2) {
        minuteurRecherche = setTimeout(() => rechercher(), 250);
      }
    });

    const formulaire = el('form', { class: 'filter-bar', onsubmit: rechercher },
      el('label', {}, 'E-mail ou téléphone', champ),
      el('button', { class: 'btn pri', type: 'submit' }, 'Rechercher'));

    content.replaceChildren(
      el('div', { class: 'top toolbar' },
        el('h1', {}, 'Diagnostic de compte'),
        el('button', { class: 'btn', type: 'button', onclick: () => rechercher(null, true) }, 'Actualiser')),
      formulaire,
      msg,
      statut,
      zoneListe,
      zoneDetail);
    if (options?.recherche) {
      champ.value = String(options.recherche);
    }
    rechercher();
    champ.focus();
  }

  // ---------- Écran Santé RLS ----------
  function vueSanteRls(content) {
    let jeton = 0;
    let actif = true;
    let tables = [];
    let filtreStatut = 'toutes';
    arreterEcran = () => { actif = false; };

    const msg = el('div', { class: 'msg', role: 'alert' });
    const statut = el('p', { class: 'info', role: 'status' });
    const zoneResume = el('div', { class: 'grille-utilisateurs' });
    const zoneTableau = el('div');

    const champRecherche = el('input', {
      placeholder: 'Nom de table (ex. user_providers)',
      'aria-label': 'Filtrer par nom de table',
      oninput: afficher,
    });

    const FILTRES = [
      ['toutes', 'Toutes'],
      ['alertes', 'Alertes uniquement'],
      ['active', 'RLS active'],
      ['inactive', 'RLS inactive'],
    ];
    const boutonsFiltre = {};
    const barreFiltres = el('div', { class: 'filter-bar' },
      el('label', {}, 'Filtrer par table', champRecherche),
      ...FILTRES.map(([cle, libelle]) => {
        const b = el('button', {
          class: 'btn' + (cle === filtreStatut ? ' pri' : ''),
          type: 'button',
          onclick: () => {
            filtreStatut = cle;
            for (const [k, btn] of Object.entries(boutonsFiltre)) {
              btn.className = 'btn' + (k === filtreStatut ? ' pri' : '');
            }
            afficher();
          },
        }, libelle);
        boutonsFiltre[cle] = b;
        return b;
      }));

    function normaliserTable(t) {
      const nom = String(t.table_nom ?? t.table_name ?? t.nom ?? t.table ?? '—');
      const rlsActive = Boolean(t.rls_active ?? t.rls_enabled ?? t.rowsecurity);
      const rlsForcee = Boolean(t.rls_forcee ?? t.rls_forced ?? t.forcerowsecurity);
      let politiquesBrutes = t.politiques ?? t.policies ?? [];
      if (typeof politiquesBrutes === 'string') {
        try { politiquesBrutes = JSON.parse(politiquesBrutes); } catch { politiquesBrutes = []; }
      }
      const politiques = Array.isArray(politiquesBrutes) ? politiquesBrutes : [];
      const nbPolitiques = Number(t.nb_politiques ?? t.policies_count ?? politiques.length ?? 0);
      return { nom, rlsActive, rlsForcee, politiques, nbPolitiques };
    }

    function badgeRls(item) {
      if (!item.rlsActive) return el('span', { class: 'b er' }, 'RLS désactivée');
      if (item.nbPolitiques === 0) return el('span', { class: 'b wa' }, 'Active sans politique');
      return el('span', { class: 'b ok' }, item.rlsForcee ? 'RLS active (forcée)' : 'RLS active');
    }

    function carteResume(titre, noeudValeur) {
      return el('section', { class: 'card indicateur-utilisateur' },
        el('p', {}, titre),
        el('strong', {}, noeudValeur));
    }

    function blocPolitique(p) {
      const nom = p.policyname ?? p.nom ?? p.name ?? 'Politique sans nom';
      const op = String(p.cmd ?? p.operation ?? p.action ?? 'ALL').toUpperCase();
      const roles = Array.isArray(p.roles) ? p.roles.join(', ') : (p.roles ?? 'public');
      const clauseUsing = p.qual ?? p.using ?? p.using_clause ?? p.clause_using ?? null;
      const clauseCheck = p.with_check ?? p.with_check_clause ?? p.clause_with_check ?? null;

      return el('div', { class: 'card', style: 'margin-bottom:8px' },
        el('div', { class: 'bar', style: 'justify-content:space-between;align-items:center;margin-bottom:8px' },
          el('strong', {}, nom),
          el('div', { class: 'acts' },
            el('span', { class: 'b ok' }, op),
            el('span', { class: 'info' }, `Rôles : ${roles || 'public'}`))),
        el('p', { class: 'sous-titre' }, 'Clause USING'),
        el('pre', { class: 'pre' }, clauseUsing ? String(clauseUsing) : 'Aucune'),
        el('p', { class: 'sous-titre', style: 'margin-top:8px' }, 'Clause WITH CHECK'),
        el('pre', { class: 'pre' }, clauseCheck ? String(clauseCheck) : 'Aucune'));
    }

    function lignesTable(item) {
      const det = el('tr', { class: 'det', hidden: '' },
        el('td', { colspan: '3' },
          item.politiques.length
            ? el('div', {}, ...item.politiques.map(blocPolitique))
            : el('p', { class: 'info' }, 'Aucune politique RLS définie sur cette table.')));

      const main = el('tr', {
        class: 'ligne-cliquable',
        tabindex: '0',
        'aria-expanded': 'false',
        onclick: () => {
          const ouvert = det.hidden;
          det.hidden = !ouvert;
          main.setAttribute('aria-expanded', ouvert ? 'true' : 'false');
          main.classList.toggle('on', ouvert);
        },
        onkeydown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            main.click();
          }
        },
      },
      el('td', {}, el('code', {}, item.nom)),
      el('td', {}, badgeRls(item)),
      el('td', {}, nombre(item.nbPolitiques)));

      return [main, det];
    }

    function afficher() {
      const q = champRecherche.value.trim().toLowerCase();
      const filtrees = tables.filter((item) => {
        if (q && !item.nom.toLowerCase().includes(q)) return false;
        if (filtreStatut === 'alertes') return !item.rlsActive || item.nbPolitiques === 0;
        if (filtreStatut === 'active') return item.rlsActive;
        if (filtreStatut === 'inactive') return !item.rlsActive;
        return true;
      });

      if (!tables.length) {
        zoneTableau.replaceChildren();
        return;
      }

      if (!filtrees.length) {
        zoneTableau.replaceChildren(
          el('section', { class: 'card' },
            el('p', { class: 'info' }, 'Aucune table ne correspond aux filtres sélectionnés.')));
        return;
      }

      zoneTableau.replaceChildren(
        el('section', { class: 'card sc' },
          el('table', { class: 'plate' },
            enteteTableau(['Table', 'Statut RLS', 'Politiques']),
            el('tbody', {}, ...filtrees.flatMap(lignesTable)))));
    }

    async function charger() {
      const courante = ++jeton;
      msg.replaceChildren();
      statut.textContent = 'Chargement de l\'état RLS…';
      zoneResume.replaceChildren();
      zoneTableau.replaceChildren();

      const { data, error } = await appeler(sb.rpc('get_sante_rls'));
      if (!actif || courante !== jeton) return;

      statut.textContent = '';
      if (error) {
        tables = [];
        msg.textContent = 'Erreur lors du chargement de la santé RLS : ' + (error.message ?? 'erreur inconnue');
        return;
      }

      const brut = Array.isArray(data) ? data : (data && typeof data === 'object' ? (data.tables ?? data.rows ?? []) : []);
      tables = brut.map(normaliserTable)
        .sort((a, b) => a.nom.localeCompare(b.nom, 'fr', { sensitivity: 'base' }));

      if (!tables.length) {
        statut.textContent = 'Aucune table retournée par le diagnostic RLS.';
        return;
      }

      const nbDesactivees = tables.filter((t) => !t.rlsActive).length;
      const nbSansPolitique = tables.filter((t) => t.rlsActive && t.nbPolitiques === 0).length;

      zoneResume.replaceChildren(
        carteResume('Tables analysées', nombre(tables.length)),
        carteResume('RLS désactivée', el('span', { class: nbDesactivees > 0 ? 'b er' : 'b ok' }, nombre(nbDesactivees))),
        carteResume('Active sans politique', el('span', { class: nbSansPolitique > 0 ? 'b wa' : 'b ok' }, nombre(nbSansPolitique))));

      afficher();
    }

    content.replaceChildren(
      el('div', { class: 'top toolbar' },
        el('h1', {}, 'Santé RLS'),
        el('button', { class: 'btn', type: 'button', onclick: charger }, 'Actualiser')),
      msg,
      statut,
      zoneResume,
      barreFiltres,
      zoneTableau);
    charger();
  }

  // ---------- Écran Anomalies ----------
  function vueAnomalies(content, aller) {
    let jeton = 0;
    let actif = true;
    let anomalies = [];
    let filtreSeverite = 'toutes';
    arreterEcran = () => { actif = false; };

    const msg = el('div', { class: 'msg', role: 'alert' });
    const statut = el('p', { class: 'info', role: 'status' });
    const zoneResume = el('div');
    const zoneTableau = el('div');

    const categorieSelect = el('select', { onchange: afficher },
      el('option', { value: '' }, 'Toutes catégories'));

    const FILTRES_SEVERITE = [
      ['toutes', 'Toutes'],
      ['critique', 'Critiques'],
      ['avertissement', 'Avertissements'],
    ];
    const boutonsSeverite = {};
    const barreFiltres = el('div', { class: 'filter-bar' },
      el('label', {}, 'Catégorie', categorieSelect),
      ...FILTRES_SEVERITE.map(([cle, libelle]) => {
        const b = el('button', {
          class: 'btn' + (cle === filtreSeverite ? ' pri' : ''),
          type: 'button',
          onclick: () => {
            filtreSeverite = cle;
            for (const [k, btn] of Object.entries(boutonsSeverite)) {
              btn.className = 'btn' + (k === filtreSeverite ? ' pri' : '');
            }
            afficher();
          },
        }, libelle);
        boutonsSeverite[cle] = b;
        return b;
      }));

    function normaliserSeverite(val) {
      const s = String(val ?? '').trim().toLowerCase();
      if (s.includes('crit') || s === 'error' || s === 'er' || s === 'high') return 'critique';
      return 'avertissement';
    }

    function normaliserAnomalie(a) {
      return {
        severite: normaliserSeverite(a.severite ?? a.niveau ?? a.severity),
        categorie: String(a.categorie ?? a.category ?? 'Général').trim() || 'Général',
        titre: String(a.titre ?? a.title ?? a.nom ?? '—'),
        entite_type: a.entite_type ?? a.entity_type ?? null,
        entite_id: a.entite_id ?? a.entity_id ?? null,
        detail: String(a.detail ?? a.description ?? a.message ?? '—'),
        detecte_depuis: a.detecte_depuis ?? a.created_at ?? a.detected_at ?? null,
      };
    }

    function formaterAnciennete(iso) {
      if (!iso) return '—';
      const ts = new Date(iso).getTime();
      if (!Number.isFinite(ts)) return '—';
      const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
      if (diffMin < 1) return 'à l’instant';
      if (diffMin < 60) return `il y a ${diffMin} min`;
      const diffH = Math.floor(diffMin / 60);
      if (diffH < 24) return `il y a ${diffH} h`;
      const diffJ = Math.floor(diffH / 24);
      return `il y a ${diffJ} j`;
    }

    function carteResume(titre, noeudValeur) {
      return el('section', { class: 'card indicateur-utilisateur' },
        el('p', {}, titre),
        el('strong', {}, noeudValeur));
    }

    function boutonAction(a) {
      if (a.entite_type === 'auth_user' || a.entite_type === 'pharmacie') {
        const cible = a.titre && a.titre !== '—' ? a.titre : String(a.entite_id ?? '');
        const btnDiag = el('button', {
          class: 'btn',
          type: 'button',
          onclick: () => aller('Diagnostic de compte', { recherche: cible }),
        }, 'Diagnostiquer');
        if (a.entite_type === 'pharmacie' && a.entite_id != null) {
          const btnFiche = el('button', {
            class: 'btn',
            type: 'button',
            onclick: () => aller('Fiche pharmacie', { pharmacieId: a.entite_id, retour: 'Anomalies' }),
          }, 'Fiche');
          return el('div', { class: 'acts action-group' }, btnDiag, btnFiche);
        }
        return btnDiag;
      }
      if (a.entite_id == null || a.entite_id === '') return '—';
      const btn = el('button', {
        class: 'btn',
        type: 'button',
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(String(a.entite_id));
            btn.textContent = 'Copié';
            setTimeout(() => { btn.textContent = 'Copier l\'ID'; }, 1500);
          } catch {
            btn.textContent = 'Indisponible';
          }
        },
      }, 'Copier l\'ID');
      return btn;
    }

    function afficher() {
      if (!anomalies.length) {
        zoneTableau.replaceChildren();
        return;
      }

      const cat = categorieSelect.value;
      const filtrees = anomalies.filter((a) => {
        if (filtreSeverite !== 'toutes' && a.severite !== filtreSeverite) return false;
        if (cat && a.categorie !== cat) return false;
        return true;
      });

      if (!filtrees.length) {
        zoneTableau.replaceChildren(
          el('section', { class: 'card' },
            el('p', { class: 'info' }, 'Aucune anomalie ne correspond aux filtres sélectionnés.')));
        return;
      }

      zoneTableau.replaceChildren(
        el('section', { class: 'card sc' },
          el('table', { class: 'plate' },
            enteteTableau(['Sévérité', 'Catégorie', 'Élément', 'Détail', 'Détectée', 'Action']),
            el('tbody', {}, ...filtrees.map((a) => el('tr', {},
              el('td', {}, el('span', { class: a.severite === 'critique' ? 'b er' : 'b wa' },
                a.severite === 'critique' ? 'Critique' : 'Avertissement')),
              el('td', {}, a.categorie),
              el('td', {},
                el('div', {}, a.titre),
                a.entite_id != null ? el('code', { class: 'info' }, String(a.entite_id)) : null),
              el('td', {}, a.detail),
              el('td', {}, formaterAnciennete(a.detecte_depuis)),
              el('td', {}, boutonAction(a))))))));
    }

    async function charger() {
      const courante = ++jeton;
      msg.replaceChildren();
      statut.textContent = 'Analyse des anomalies en cours…';
      zoneResume.replaceChildren();
      zoneTableau.replaceChildren();

      const { data, error } = await appeler(sb.rpc('get_anomalies_connues'));
      if (!actif || courante !== jeton) return;

      statut.textContent = '';
      if (error) {
        anomalies = [];
        msg.textContent = 'Erreur lors du chargement des anomalies : ' + (error.message ?? 'erreur inconnue');
        return;
      }

      anomalies = (data ?? []).map(normaliserAnomalie);

      const precedenteCat = categorieSelect.value;
      const categories = [...new Set(anomalies.map((a) => a.categorie))]
        .sort((a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' }));
      categorieSelect.replaceChildren(
        el('option', { value: '' }, 'Toutes catégories'),
        ...categories.map((c) => el('option', { value: c }, c)));
      if (precedenteCat && categories.includes(precedenteCat)) categorieSelect.value = precedenteCat;

      if (!anomalies.length) {
        zoneResume.replaceChildren(
          el('section', { class: 'card' },
            el('span', { class: 'b ok' }, 'Système sain'),
            ' ',
            el('span', { class: 'info' }, 'Aucune anomalie détectée sur le système.')));
        afficher();
        return;
      }

      const nbCritiques = anomalies.filter((a) => a.severite === 'critique').length;
      const nbAvertissements = anomalies.filter((a) => a.severite === 'avertissement').length;

      zoneResume.replaceChildren(
        el('div', { class: 'grille-utilisateurs' },
          carteResume('Total des anomalies', nombre(anomalies.length)),
          carteResume('Critiques', el('span', { class: nbCritiques > 0 ? 'b er' : 'b ok' }, nombre(nbCritiques))),
          carteResume('Avertissements', el('span', { class: nbAvertissements > 0 ? 'b wa' : 'b ok' }, nombre(nbAvertissements)))));

      afficher();
    }

    content.replaceChildren(
      el('div', { class: 'top toolbar' },
        el('h1', {}, 'Anomalies'),
        el('button', { class: 'btn', type: 'button', onclick: charger }, 'Actualiser')),
      msg,
      statut,
      zoneResume,
      barreFiltres,
      zoneTableau);
    charger();
  }

  // ---------- Écran Fiche complète de pharmacie ----------
  function vueFichePharmacie(content, aller, options) {
    let jeton = 0;
    let actif = true;
    arreterEcran = () => { actif = false; };

    const pharmacieId = options?.pharmacieId;
    const retourEcran = options?.retour ?? 'Pharmacies';
    const revenir = () => (options?._retourArriere ? options._retourArriere() : aller(retourEcran));

    const msg = el('div', { class: 'msg', role: 'alert' });
    const statut = el('p', { class: 'info', role: 'status' });
    const entete = el('div', { class: 'top toolbar' });
    const barreOnglets = el('div', { class: 'onglets section-gap', role: 'tablist', 'aria-label': 'Sections de la fiche pharmacie' });
    const corps = el('div', { class: 'zone-onglet' });
    const zoneActivite = el('div', { class: 'zone-onglet', hidden: '' });
    let ongletActif = 'donnees';
    let activiteChargee = false;

    const btnOngletDonnees = el('button', {
      class: 'onglet on',
      type: 'button',
      role: 'tab',
      'aria-selected': 'true',
      onclick: () => basculerOnglet('donnees'),
    }, 'Données & Catalogue');
    const btnOngletActivite = el('button', {
      class: 'onglet',
      type: 'button',
      role: 'tab',
      'aria-selected': 'false',
      onclick: () => basculerOnglet('activite'),
    }, 'Historique d\'activité');
    barreOnglets.append(btnOngletDonnees, btnOngletActivite);

    function basculerOnglet(cle) {
      ongletActif = cle;
      btnOngletDonnees.classList.toggle('on', cle === 'donnees');
      btnOngletDonnees.setAttribute('aria-selected', cle === 'donnees' ? 'true' : 'false');
      btnOngletActivite.classList.toggle('on', cle === 'activite');
      btnOngletActivite.setAttribute('aria-selected', cle === 'activite' ? 'true' : 'false');
      corps.hidden = cle !== 'donnees';
      zoneActivite.hidden = cle !== 'activite';
      if (cle === 'activite' && !activiteChargee) chargerActivite();
    }

    const JOURS = {
      1: 'Lundi', 2: 'Mardi', 3: 'Mercredi', 4: 'Jeudi',
      5: 'Vendredi', 6: 'Samedi', 7: 'Dimanche',
    };

    const formaterDateHeure = (v) => (v ? new Date(v).toLocaleString('fr-FR') : '—');
    const formaterDate = (v) => {
      if (!v) return '—';
      const d = dateDeIso(v);
      return d ? d.toLocaleDateString('fr-FR') : new Date(v).toLocaleDateString('fr-FR');
    };

    function badgeStatut(s) {
      const val = String(s ?? '').trim().toLowerCase();
      if (val === 'actif') return el('span', { class: 'b ok' }, s);
      if (val === 'en_attente') return el('span', { class: 'b wa' }, 'En attente');
      if (!val) return el('span', { class: 'b wa' }, 'Non renseigné');
      return el('span', { class: 'b er' }, s);
    }

    function badgeDisponibilite(v) {
      const val = String(v ?? '').trim().toLowerCase();
      if (val === 'disponible') return el('span', { class: 'b ok' }, v);
      if (!val) return el('span', { class: 'b wa' }, 'Non renseignée');
      return el('span', { class: 'b er' }, v);
    }

    function ligneInfo(libelle, valeur) {
      return el('tr', {}, el('th', {}, libelle), el('td', {}, valeur));
    }

    function carteCompteur(titre, valeur) {
      return el('section', { class: 'card indicateur-utilisateur' },
        el('p', {}, titre),
        el('strong', {}, nombre(valeur)));
    }

    async function charger() {
      if (pharmacieId == null || !Number.isFinite(Number(pharmacieId))) {
        statut.textContent = '';
        msg.textContent = 'Identifiant de pharmacie manquant ou invalide.';
        return;
      }

      const courante = ++jeton;
      msg.replaceChildren();
      statut.textContent = 'Chargement de la fiche pharmacie…';
      corps.replaceChildren();

      const [resFiche, resPos, resVilles] = await Promise.all([
        appeler(sb.rpc('get_fiche_pharmacie', { p_pharmacie_id: Number(pharmacieId) })),
        appeler(sb.from('pharmacies')
          .select('id, ville, ville_id, latitude, longitude, position_source, position_validee_le')
          .eq('id', Number(pharmacieId))
          .maybeSingle()),
        appeler(sb.from('villes')
          .select('id, nom, slug, latitude, longitude, rayon_km, actif')),
      ]);
      if (!actif || courante !== jeton) return;

      statut.textContent = '';
      if (resFiche.error) {
        msg.textContent = 'Erreur lors du chargement de la fiche pharmacie : ' + (resFiche.error.message ?? 'erreur inconnue');
        return;
      }

      const fiche = Array.isArray(resFiche.data) ? resFiche.data[0] : resFiche.data;
      if (!fiche) {
        msg.textContent = 'Fiche pharmacie introuvable.';
        return;
      }

      const pBrut = fiche.pharmacie ?? fiche;
      const p = {
        ...pBrut,
        ...(resPos.data ?? {}),
      };
      const villesParId = resVilles.error
        ? null
        : new Map((resVilles.data ?? []).map((v) => [Number(v.id), v]));
      const analysePos = analyserPositionPharmacie(p, villesParId);
      const stats = fiche.stats ?? {};
      const horaires = Array.isArray(fiche.horaires) ? fiche.horaires : [];
      const gardes = Array.isArray(fiche.gardes) ? fiche.gardes : [];
      const fermetures = Array.isArray(fiche.fermetures) ? fiche.fermetures : [];
      const offres = Array.isArray(fiche.offres) ? fiche.offres : [];

      const aujourdhuiIso = isoJour(dateDouala());
      const expireRaw = p.abonnement_expire_le;
      const expireIso = expireRaw ? String(expireRaw).slice(0, 10) : null;
      const estExpire = Boolean(expireIso && expireIso < aujourdhuiIso);

      entete.replaceChildren(
        el('div', { class: 'bar', style: 'align-items:center' },
          el('button', { class: 'btn', type: 'button', onclick: revenir }, '← Retour'),
          el('h1', {}, p.nom ?? `Pharmacie #${pharmacieId}`),
          badgeStatut(p.statut),
          el('span', { class: p.visible ? 'b ok' : 'b wa' }, p.visible ? 'Visible' : 'Masquée'),
          !analysePos.validee
            ? el('span', { class: 'b wa' }, 'Position non validée')
            : el('span', { class: 'b ok' }, 'Position validée'),
          analysePos.alertes.length > 0
            ? el('span', { class: analysePos.alertes.some((a) => a.niveau === 'er') ? 'b er' : 'b wa' },
                analysePos.alertes.length === 1 ? '1 alerte position' : `${analysePos.alertes.length} alertes position`)
            : null,
          expireRaw
            ? el('span', { class: estExpire ? 'b er' : 'b ok' },
                `Abonnement : ${formaterDate(expireRaw)}${estExpire ? ' (expiré)' : ''}`)
            : el('span', { class: 'b wa' }, 'Sans abonnement')),
        el('button', { class: 'btn', type: 'button', onclick: charger }, 'Actualiser'));

      // Photo de la pharmacie
      function resoudreUrlPhoto(photo) {
        const brut = String(photo ?? '').trim();
        if (!brut) return null;
        if (/^(https?:\/\/|data:)/i.test(brut)) return brut;
        const base = url.replace(/\/$/, '');
        const chemin = brut.replace(/^\/+/, '');
        if (chemin.startsWith('storage/v1/')) return `${base}/${chemin}`;
        return `${base}/storage/v1/object/public/${chemin}`;
      }

      let blocPhoto = null;
      if (p.photo) {
        const photoUrl = resoudreUrlPhoto(p.photo);
        const zonePhoto = el('div');
        const img = el('img', {
          src: photoUrl,
          alt: `Photo de ${p.nom ?? 'la pharmacie'}`,
          width: '260',
          onerror: () => {
            zonePhoto.replaceChildren(el('p', { class: 'info' }, `Image introuvable : ${String(p.photo)}`));
          },
        });
        zonePhoto.append(img);
        blocPhoto = el('div', {}, el('p', { class: 'sous-titre' }, 'Photo'), zonePhoto);
      }

      // Informations générales
      const blocAlertesPosition = analysePos.alertes.length
        ? el('div', { class: 'alertes-position' },
            ...analysePos.alertes.map((a) => el('div', { class: `alerte-position ${a.niveau}` }, a.texte)))
        : null;

      const blocInfos = el('section', { class: 'card' },
        el('h2', {}, 'Informations générales'),
        el('table', { class: 'plate' },
          el('tbody', {},
            ligneInfo('ID', String(p.id ?? pharmacieId)),
            ligneInfo('E-mail propriétaire', fiche.owner_email ?? p.owner_email ?? '—'),
            ligneInfo('Téléphone', p.telephone ?? '—'),
            ligneInfo('Ville rattachée', analysePos.villeRattachee
              ? `${analysePos.villeRattachee.nom}${analysePos.villeRattachee.actif ? '' : ' (désactivée)'}`
              : el('span', { class: 'b er' }, 'Aucune ville rattachée')),
            ligneInfo('Ville (texte saisi)', p.ville ?? '—'),
            ligneInfo('Emplacement', p.emplacement ?? '—'),
            ligneInfo('Coordonnées GPS', analysePos.coordsManquantes
              ? el('span', { class: 'b er' }, 'Coordonnées manquantes ou (0, 0)')
              : `${coordonnee(p.latitude)}, ${coordonnee(p.longitude)}`),
            analysePos.villeRattachee && analysePos.distanceCentreKm != null
              ? ligneInfo('Distance au centre',
                  `${decimal(analysePos.distanceCentreKm)} km / ${decimal(analysePos.villeRattachee.rayon_km)} km (${pourcent((analysePos.distanceCentreKm / Number(analysePos.villeRattachee.rayon_km)) * 100)})`)
              : null,
            ligneInfo('Validation de la position', analysePos.validee
              ? el('span', {},
                  el('span', { class: 'b ok' }, 'Validée'),
                  ` le ${formaterDateHeure(p.position_validee_le)} — Source : ${libellePositionSource(p.position_source)}`)
              : el('span', { class: 'b wa' }, 'Position non validée')),
            ligneInfo('Date d\'inscription', formaterDateHeure(p.created_at)))),
        blocAlertesPosition,
        blocPhoto);

      // Compteurs stats
      const totalOffres = stats.total_offres ?? offres.length;
      const offresDispo = stats.offres_disponibles
        ?? offres.filter((o) => String(o.disponibilite ?? '').trim().toLowerCase() === 'disponible').length;
      const totalConsult = stats.total_consultations ?? 0;

      const blocStats = el('div', { class: 'grille-utilisateurs' },
        carteCompteur('Total d\'offres', totalOffres),
        carteCompteur('Offres disponibles', offresDispo),
        carteCompteur('Total consultations', totalConsult));

      // Horaires hebdomadaires
      const horairesTries = [...horaires].sort((a, b) => Number(a.jour_semaine ?? a.jour ?? 0) - Number(b.jour_semaine ?? b.jour ?? 0));
      const blocHoraires = el('section', { class: 'card sc' },
        el('h2', {}, 'Horaires hebdomadaires'),
        horairesTries.length
          ? el('table', { class: 'plate' },
              enteteTableau(['Jour', 'Ouverture', 'Fermeture']),
              el('tbody', {}, ...horairesTries.map((h) => {
                const jourVal = h.jour_semaine ?? h.jour;
                const jourLibelle = JOURS[Number(jourVal)] ?? (jourVal != null ? `Jour ${jourVal}` : '—');
                return el('tr', {},
                  el('td', {}, jourLibelle),
                  el('td', {}, h.heure_ouverture ?? h.ouverture ?? '—'),
                  el('td', {}, h.heure_fermeture ?? h.fermeture ?? '—'));
              })))
          : el('p', { class: 'info' }, 'Aucun horaire configuré.'));

      // Gardes & Fermetures
      const maintenant = Date.now();
      const blocGardesFermetures = el('section', { class: 'card sc' },
        el('h2', {}, 'Gardes & Fermetures'),
        el('h3', {}, 'Gardes'),
        gardes.length
          ? el('table', { class: 'plate' },
              enteteTableau(['Début', 'Fin', 'État']),
              el('tbody', {}, ...gardes.map((g) => {
                const d1 = g.debut ? new Date(g.debut).getTime() : NaN;
                const d2 = g.fin ? new Date(g.fin).getTime() : NaN;
                const enCours = Number.isFinite(d1) && Number.isFinite(d2) && maintenant >= d1 && maintenant <= d2;
                return el('tr', {},
                  el('td', {}, formaterDateHeure(g.debut)),
                  el('td', {}, formaterDateHeure(g.fin)),
                  el('td', {}, enCours ? el('span', { class: 'b ok' }, 'En cours') : '—'));
              })))
          : el('p', { class: 'info' }, 'Aucune garde enregistrée.'),
        el('h3', { style: 'margin-top:16px' }, 'Fermetures'),
        fermetures.length
          ? el('table', { class: 'plate' },
              enteteTableau(['Début', 'Fin', 'Motif']),
              el('tbody', {}, ...fermetures.map((f) => el('tr', {},
                el('td', {}, formaterDateHeure(f.debut)),
                el('td', {}, formaterDateHeure(f.fin)),
                el('td', {}, f.motif ?? '—')))))
          : el('p', { class: 'info' }, 'Aucune fermeture enregistrée.'));

      // Catalogue des offres
      const champFiltreOffres = el('input', {
        placeholder: 'Nom du médicament',
        'aria-label': 'Filtrer les offres par médicament',
      });
      const zoneTableauOffres = el('div');

      function afficherOffres() {
        const q = champFiltreOffres.value.trim().toLowerCase();
        const filtrees = offres.filter((o) => {
          const medNom = String(o.medicament ?? o.medicament_nom ?? o.nom_medicament ?? '').toLowerCase();
          return !q || medNom.includes(q);
        });
        if (!offres.length) {
          zoneTableauOffres.replaceChildren(el('p', { class: 'info' }, 'Aucune offre enregistrée.'));
          return;
        }
        if (!filtrees.length) {
          zoneTableauOffres.replaceChildren(el('p', { class: 'info' }, 'Aucune offre ne correspond à ce médicament.'));
          return;
        }
        zoneTableauOffres.replaceChildren(
          el('table', { class: 'plate' },
            enteteTableau(['Médicament', 'Prix', 'Disponibilité', 'Ajoutée le']),
            el('tbody', {}, ...filtrees.map((o) => el('tr', {},
              el('td', {}, o.medicament ?? o.medicament_nom ?? o.nom_medicament ?? '—'),
              el('td', {}, o.prix != null ? `${nombre(o.prix)} FCFA` : '—'),
              el('td', {}, badgeDisponibilite(o.disponibilite)),
              el('td', {}, formaterDateHeure(o.created_at)))))));
      }

      champFiltreOffres.addEventListener('input', afficherOffres);
      afficherOffres();

      const blocOffres = el('section', { class: 'card sc' },
        el('h2', {}, 'Catalogue des offres'),
        el('div', { class: 'filter-bar' },
          el('label', {}, 'Filtrer par médicament', champFiltreOffres)),
        zoneTableauOffres);

      corps.replaceChildren(blocInfos, blocStats, blocHoraires, blocGardesFermetures, blocOffres);
    }

    let jetonActivite = 0;
    let filtreCatPharmacie = 'toutes';
    let lignesActivitePharmacie = [];
    const CATEGORIES_PHARMACIE = [
      ['toutes', 'Toutes'],
      ['catalogue', 'Catalogue & Prix'],
      ['consultation', 'Consultation reçue'],
      ['audit', 'Audit système'],
    ];

    const normaliserTexteCat = (s) => String(s ?? '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

    function badgeCategorieActivite(cat) {
      const n = normaliserTexteCat(cat);
      if (n.includes('audit') || n.includes('alerte')) return el('span', { class: 'b wa' }, cat);
      return el('span', { class: 'b ok' }, cat);
    }

    function afficherActivitePharmacie(zoneTableau, statutAct, msgAct) {
      if (msgAct.textContent) return;
      const filtrees = lignesActivitePharmacie.filter((a) => {
        if (filtreCatPharmacie === 'toutes') return true;
        return normaliserTexteCat(a.categorie).includes(filtreCatPharmacie);
      });
      if (!lignesActivitePharmacie.length) {
        zoneTableau.replaceChildren(
          el('section', { class: 'card' }, el('p', { class: 'info' }, 'Aucune activité enregistrée pour cette pharmacie.')));
        return;
      }
      if (!filtrees.length) {
        zoneTableau.replaceChildren(
          el('section', { class: 'card' }, el('p', { class: 'info' }, 'Aucun événement dans cette catégorie.')));
        return;
      }
      zoneTableau.replaceChildren(
        el('section', { class: 'card sc' },
          el('table', { class: 'plate' },
            enteteTableau(['Date', 'Catégorie', 'Opération', 'Détail']),
            el('tbody', {}, ...filtrees.map((a) => el('tr', {},
              el('td', {}, formaterDateHeure(a.date)),
              el('td', {}, badgeCategorieActivite(a.categorie)),
              el('td', {}, a.resume),
              el('td', {}, a.detail)))))));
      statutAct.textContent = `${nombre(filtrees.length)} événement(s) affiché(s)`;
    }

    async function chargerActivite() {
      if (pharmacieId == null || !Number.isFinite(Number(pharmacieId))) return;
      activiteChargee = true;
      const courante = ++jetonActivite;

      const msgAct = el('div', { class: 'msg', role: 'alert' });
      const statutAct = el('p', { class: 'info', role: 'status' }, 'Chargement de l\'historique d\'activité…');
      const zoneTableau = el('div');
      const boutonsCat = {};
      const barreCat = el('div', { class: 'filter-bar' },
        ...CATEGORIES_PHARMACIE.map(([cle, libelle]) => {
          const b = el('button', {
            class: 'btn' + (cle === filtreCatPharmacie ? ' pri' : ''),
            type: 'button',
            onclick: () => {
              filtreCatPharmacie = cle;
              for (const [k, btn] of Object.entries(boutonsCat)) {
                btn.className = 'btn' + (k === filtreCatPharmacie ? ' pri' : '');
              }
              afficherActivitePharmacie(zoneTableau, statutAct, msgAct);
            },
          }, libelle);
          boutonsCat[cle] = b;
          return b;
        }));

      zoneActivite.replaceChildren(barreCat, msgAct, statutAct, zoneTableau);

      const { data, error } = await appeler(sb.rpc('get_activite_pharmacie', {
        p_pharmacie_id: Number(pharmacieId),
        p_limit: 100,
      }));
      if (!actif || courante !== jetonActivite) return;

      statutAct.textContent = '';
      if (error) {
        lignesActivitePharmacie = [];
        msgAct.textContent = 'Erreur lors du chargement de l\'activité : ' + (error.message ?? 'erreur inconnue');
        return;
      }

      lignesActivitePharmacie = (Array.isArray(data) ? data : []).map((a) => ({
        date: a.horodatage ?? a.created_at ?? a.cree_le ?? a.date ?? null,
        categorie: String(a.categorie ?? a.type ?? 'Autre'),
        resume: String(a.resume ?? a.titre ?? a.operation ?? a.action ?? '—'),
        detail: String(a.detail ?? a.description ?? '—'),
      }));
      const zoneStats = el('div', { class: 'zone-onglet' });
      const blocStatsAct = construireStatistiquesActivite(lignesActivitePharmacie, CATEGORIES_PHARMACIE);
      if (blocStatsAct) zoneStats.append(blocStatsAct);
      zoneActivite.replaceChildren(zoneStats, barreCat, msgAct, statutAct, zoneTableau);
      afficherActivitePharmacie(zoneTableau, statutAct, msgAct);
    }

    function actualiserTout() {
      charger();
      if (ongletActif === 'activite') chargerActivite();
      else activiteChargee = false;
    }

    entete.replaceChildren(
      el('div', { class: 'bar', style: 'align-items:center' },
        el('button', { class: 'btn', type: 'button', onclick: revenir }, '← Retour'),
        el('h1', {}, 'Fiche pharmacie')),
      el('button', { class: 'btn', type: 'button', onclick: actualiserTout }, 'Actualiser'));

    content.replaceChildren(entete, barreOnglets, msg, statut, corps, zoneActivite);
    charger();
  }

  // ---------- Écran Utilisateurs ----------
  function vueUtilisateurs(content, aller) {
    const LIMITE = 50;
    let jeton = 0;
    let actif = true;
    let page = 0;
    let filtre = 'tous';
    let minuteur = null;
    arreterEcran = () => { actif = false; };

    const compteurBadge = el('span', { class: 'b ok' }, '0');
    const msg = el('div', { class: 'msg', role: 'alert' });
    const statut = el('p', { class: 'info', role: 'status' });
    const zoneTableau = el('div');

    const champRecherche = el('input', {
      placeholder: 'Nom, prénom, e-mail ou ID',
      'aria-label': 'Rechercher un utilisateur',
      oninput: () => {
        clearTimeout(minuteur);
        minuteur = setTimeout(() => { page = 0; charger(); }, 250);
      },
      onkeydown: (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          clearTimeout(minuteur);
          page = 0;
          charger();
        }
      },
    });

    const FILTRES = [
      ['tous', 'Tous'],
      ['confirmes', 'E-mail confirmé'],
      ['non_confirmes', 'Non confirmés'],
      ['actifs_30j', 'Actifs (30j)'],
    ];
    const boutonsFiltre = {};
    const barreFiltres = el('div', { class: 'filter-bar' },
      el('label', {}, 'Rechercher', champRecherche),
      ...FILTRES.map(([cle, libelle]) => {
        const b = el('button', {
          class: 'btn' + (cle === filtre ? ' pri' : ''),
          type: 'button',
          onclick: () => {
            filtre = cle;
            page = 0;
            for (const [k, btn] of Object.entries(boutonsFiltre)) {
              btn.className = 'btn' + (k === filtre ? ' pri' : '');
            }
            charger();
          },
        }, libelle);
        boutonsFiltre[cle] = b;
        return b;
      }));

    const formaterDateHeure = (v) => (v ? new Date(v).toLocaleString('fr-FR') : '—');

    function formaterProviders(providers) {
      if (Array.isArray(providers) && providers.length) {
        return providers.map((p) => {
          const s = String(p ?? '').trim();
          return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'E-mail';
        }).join(', ');
      }
      if (typeof providers === 'string' && providers.trim()) {
        return providers.trim();
      }
      return 'E-mail';
    }

    async function charger() {
      const courante = ++jeton;
      msg.replaceChildren();
      statut.textContent = 'Chargement des utilisateurs…';
      zoneTableau.replaceChildren();

      const { data, error } = await appeler(sb.rpc('get_liste_utilisateurs', {
        p_recherche: champRecherche.value.trim(),
        p_filtre: filtre,
        p_limit: LIMITE,
        p_offset: page * LIMITE,
      }));
      if (!actif || courante !== jeton) return;

      statut.textContent = '';
      if (error) {
        compteurBadge.textContent = '0';
        msg.textContent = 'Erreur lors du chargement des utilisateurs : ' + (error.message ?? 'erreur inconnue');
        return;
      }

      const rows = Array.isArray(data) ? data : [];
      compteurBadge.textContent = `${nombre(rows.length)} affiché(s)`;

      if (!rows.length) {
        zoneTableau.replaceChildren(
          el('section', { class: 'card' },
            el('p', { class: 'info' }, 'Aucun utilisateur trouvé.')),
          page > 0
            ? el('div', { class: 'pagination' },
                el('button', {
                  class: 'btn',
                  type: 'button',
                  onclick: () => { page -= 1; charger(); },
                }, 'Précédent'))
            : null);
        return;
      }

      const lignes = rows.map((u) => {
        const nomComplet = [u.prenom, u.nom].filter(Boolean).join(' ') || 'Sans nom';
        const uid = u.utilisateur_id ?? u.id ?? '—';
        const emailConfirme = Boolean(u.email_confirme ?? u.email_confirmed_at);
        const nbConsult = Number(u.nb_consultations ?? 0);
        const nbAlertes = Number(u.nb_alertes_actives ?? u.nb_alertes ?? 0);
        const creeLe = u.cree_le ?? u.created_at;
        const derniere = u.derniere_connexion_le ?? u.last_sign_in_at;
        const activite = u.derniere_activite_le;
        const cibleDiag = u.email || u.auth_id || '';
        const texteConnexion = derniere
          ? `Dernière : ${formaterDateHeure(derniere)}`
          : (activite ? `Activité : ${formaterDateHeure(activite)}` : 'Jamais connecté');

        return el('tr', {},
          el('td', {},
            el('div', {}, nomComplet),
            el('code', { class: 'info' }, `#${uid}`),
            u.auth_id == null ? el('div', {}, el('span', { class: 'b wa' }, 'Sans lien Auth')) : null),
          el('td', {},
            el('div', {}, u.email ?? '—'),
            el('span', { class: emailConfirme ? 'b ok' : 'b wa' },
              emailConfirme ? 'Confirmé' : 'Non confirmé')),
          el('td', {}, formaterProviders(u.providers)),
          el('td', {},
            el('div', {}, `${nombre(nbConsult)} consultation(s)`),
            el('div', { class: 'info' }, `${nombre(nbAlertes)} alerte(s) active(s)`)),
          el('td', {},
            el('div', {}, `Inscrit : ${formaterDateHeure(creeLe)}`),
            el('div', { class: 'info' }, texteConnexion)),
          el('td', {},
            el('div', { class: 'acts action-group' },
              cibleDiag
                ? el('button', {
                    class: 'btn',
                    type: 'button',
                    onclick: () => aller('Diagnostic de compte', { recherche: cibleDiag }),
                  }, 'Diagnostiquer')
                : null,
              uid !== '—'
                ? el('button', {
                    class: 'btn',
                    type: 'button',
                    onclick: () => aller('Activité utilisateur', { utilisateurId: uid, nom: nomComplet, email: u.email }),
                  }, 'Activité')
                : null)));
      });

      const pagination = el('div', { class: 'pagination' },
        el('button', {
          class: 'btn',
          type: 'button',
          disabled: page <= 0 ? 'disabled' : null,
          onclick: () => { page -= 1; charger(); },
        }, 'Précédent'),
        el('span', { class: 'info' }, `Page ${page + 1}`),
        el('button', {
          class: 'btn',
          type: 'button',
          disabled: rows.length < LIMITE ? 'disabled' : null,
          onclick: () => { page += 1; charger(); },
        }, 'Suivant'));

      zoneTableau.replaceChildren(
        el('section', { class: 'card sc' },
          el('table', { class: 'plate' },
            enteteTableau(['Utilisateur', 'E-mail', 'Connexion', 'Activité', 'Dates', 'Action']),
            el('tbody', {}, ...lignes))),
        pagination);
    }

    content.replaceChildren(
      el('div', { class: 'top toolbar' },
        el('div', { class: 'bar', style: 'align-items:center' },
          el('h1', {}, 'Utilisateurs'),
          compteurBadge),
        el('button', { class: 'btn', type: 'button', onclick: charger }, 'Actualiser')),
      barreFiltres,
      msg,
      statut,
      zoneTableau);
    charger();
  }

  // ---------- Statistiques & graphiques SVG d'activité ----------
  function construireStatistiquesActivite(activites, categoriesConfig) {
    if (!activites.length) return null;

    const svgEl = (tag, attrs = {}, ...kids) => {
      const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (v != null) n.setAttribute(k, String(v));
      }
      n.append(...kids.filter((x) => x != null));
      return n;
    };

    const normaliser = (s) => String(s ?? '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const formaterDateHeure = (v) => (v ? new Date(v).toLocaleString('fr-FR') : '—');
    const jourDoualaFmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit',
    });

    function ancienneteRelative(iso) {
      if (!iso) return '—';
      const ts = new Date(iso).getTime();
      if (!Number.isFinite(ts)) return '—';
      const min = Math.max(0, Math.floor((Date.now() - ts) / 60000));
      if (min < 1) return 'à l’instant';
      if (min < 60) return `il y a ${min} min`;
      const h = Math.floor(min / 60);
      if (h < 24) return `il y a ${h} h`;
      return `il y a ${Math.floor(h / 24)} j`;
    }

    // Comptages par jour et dernière activité
    const parJour = new Map();
    let derniereTs = -Infinity;
    let derniereIso = null;
    for (const a of activites) {
      if (!a.date) continue;
      const d = new Date(a.date);
      const ts = d.getTime();
      if (!Number.isFinite(ts)) continue;
      if (ts > derniereTs) { derniereTs = ts; derniereIso = a.date; }
      const iso = jourDoualaFmt.format(d);
      parJour.set(iso, (parJour.get(iso) ?? 0) + 1);
    }

    let jourMax = null;
    let maxJourCount = 0;
    for (const [iso, cnt] of parJour.entries()) {
      if (cnt > maxJourCount) { maxJourCount = cnt; jourMax = iso; }
    }

    // Répartition par catégorie
    const total = activites.length;
    const cats = categoriesConfig.filter(([cle]) => cle !== 'toutes');
    const repartition = cats.map(([cle, libelle]) => {
      const count = activites.filter((a) => normaliser(a.categorie).includes(cle)).length;
      const pct = total > 0 ? (count * 100) / total : 0;
      return { cle, libelle, count, pct };
    });

    // Cartes KPI
    const carteKpi = (titre, val, sous) => el('section', { class: 'card indicateur-utilisateur' },
      el('p', {}, titre),
      el('strong', {}, val),
      sous ? el('p', {}, sous) : null);

    const kpis = el('div', { class: 'grille-utilisateurs' },
      carteKpi('Total d\'actions', nombre(total)),
      carteKpi('Dernière activité', derniereIso ? ancienneteRelative(derniereIso) : '—',
        derniereIso ? formaterDateHeure(derniereIso) : null),
      carteKpi('Jour le plus actif', jourMax ? etiquetteDateComplete(jourMax) : '—',
        jourMax ? `${nombre(maxJourCount)} action(s)` : null),
      ...repartition.map((r) => carteKpi(r.libelle, nombre(r.count), pourcent(r.pct))));

    // 1) SVG Histogramme 14 derniers jours
    const finDate = dateDouala();
    const jours14 = Array.from({ length: 14 }, (_, i) => {
      const d = ajouterJours(finDate, i - 13);
      const iso = isoJour(d);
      return { iso, label: etiquetteJour(iso), count: parJour.get(iso) ?? 0 };
    });
    const max14 = Math.max(1, ...jours14.map((j) => j.count));
    const svgW = 560;
    const svgH = 180;
    const padB = 28;
    const padT = 22;
    const zoneH = svgH - padB - padT;
    const step = svgW / 14;
    const barW = Math.floor(step * 0.62);

    const barres14 = jours14.flatMap((j, idx) => {
      const h = j.count > 0 ? Math.max(4, Math.round((j.count / max14) * zoneH)) : 2;
      const x = Math.round(idx * step + (step - barW) / 2);
      const y = padT + zoneH - h;
      const rect = svgEl('rect', {
        x, y, width: barW, height: h, rx: 3,
        fill: j.count > 0 ? COULEURS.vert : COULEURS.grille,
      }, svgEl('title', {}, `${etiquetteDateComplete(j.iso)} : ${nombre(j.count)} action(s)`));
      const lbl = svgEl('text', {
        x: x + barW / 2, y: svgH - 8, 'text-anchor': 'middle',
        'font-size': '10', fill: COULEURS.discret,
      }, j.label);
      const valTxt = j.count > 0
        ? svgEl('text', {
            x: x + barW / 2, y: y - 5, 'text-anchor': 'middle',
            'font-size': '10', fill: COULEURS.texte,
          }, String(j.count))
        : null;
      return [rect, lbl, valTxt];
    });

    const carte14j = el('section', { class: 'card carte-graphique' },
      el('h2', {}, 'Évolution sur les 14 derniers jours'),
      svgEl('svg', { viewBox: `0 0 ${svgW} ${svgH}`, role: 'img', 'aria-label': 'Évolution sur les 14 derniers jours' },
        ...barres14));

    // 2) SVG Répartition par type d'activité
    const palette = [COULEURS.vert, COULEURS.ocre, COULEURS.rouge, COULEURS.gris, '#1D7874'];
    const rowH = 34;
    const repW = 520;
    const repH = Math.max(60, repartition.length * rowH + 8);
    const barMaxW = 240;
    const barX = 155;

    const lignesRep = repartition.flatMap((r, idx) => {
      const y = idx * rowH + 8;
      const w = r.pct > 0 ? Math.max(4, Math.round((r.pct / 100) * barMaxW)) : 0;
      const couleur = palette[idx % palette.length];
      return [
        svgEl('text', { x: 4, y: y + 15, 'font-size': '12', fill: COULEURS.texte }, r.libelle),
        svgEl('rect', { x: barX, y: y + 4, width: barMaxW, height: 14, rx: 4, fill: COULEURS.grille }),
        w > 0 ? svgEl('rect', { x: barX, y: y + 4, width: w, height: 14, rx: 4, fill: couleur },
          svgEl('title', {}, `${r.libelle} : ${nombre(r.count)} (${pourcent(r.pct)})`)) : null,
        svgEl('text', { x: barX + barMaxW + 10, y: y + 15, 'font-size': '12', fill: COULEURS.discret },
          `${nombre(r.count)} (${pourcent(r.pct)})`),
      ];
    });

    const carteRep = el('section', { class: 'card carte-graphique' },
      el('h2', {}, 'Répartition par type d\'activité'),
      svgEl('svg', { viewBox: `0 0 ${repW} ${repH}`, role: 'img', 'aria-label': 'Répartition par type d\'activité' },
        ...lignesRep));

    return el('div', { class: 'zone-onglet' },
      kpis,
      el('div', { class: 'graphiques-utilisateurs' }, carte14j, carteRep));
  }

  // ---------- Écran Activité d'un utilisateur ----------
  function vueActiviteUtilisateur(content, _aller, options) {
    let jeton = 0;
    let actif = true;
    let filtreCat = 'toutes';
    let activites = [];
    arreterEcran = () => { actif = false; };

    const utilisateurId = options?.utilisateurId;
    const nomAffiche = options?.nom || (utilisateurId != null ? `Utilisateur #${utilisateurId}` : 'Utilisateur');
    const emailAffiche = options?.email || '';

    const msg = el('div', { class: 'msg', role: 'alert' });
    const statut = el('p', { class: 'info', role: 'status' });
    const zoneStats = el('div');
    const zoneTableau = el('div');

    const CATEGORIES = [
      ['toutes', 'Toutes'],
      ['recherche', 'Recherche'],
      ['consultation', 'Consultation'],
      ['avis', 'Avis'],
      ['alerte', 'Alerte médicament'],
      ['contact', 'Contact pharmacie'],
    ];
    const normaliserCat = (s) => String(s ?? '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

    const boutonsCat = {};
    const barreFiltres = el('div', { class: 'filter-bar' },
      ...CATEGORIES.map(([cle, libelle]) => {
        const b = el('button', {
          class: 'btn' + (cle === filtreCat ? ' pri' : ''),
          type: 'button',
          onclick: () => {
            filtreCat = cle;
            for (const [k, btn] of Object.entries(boutonsCat)) {
              btn.className = 'btn' + (k === filtreCat ? ' pri' : '');
            }
            afficher();
          },
        }, libelle);
        boutonsCat[cle] = b;
        return b;
      }));

    const formaterDateHeure = (v) => (v ? new Date(v).toLocaleString('fr-FR') : '—');

    function badgeCategorie(cat) {
      const n = normaliserCat(cat);
      if (n.includes('alerte')) return el('span', { class: 'b wa' }, cat);
      return el('span', { class: 'b ok' }, cat);
    }

    function afficher() {
      if (!activites.length) {
        zoneTableau.replaceChildren(
          el('section', { class: 'card' },
            el('p', { class: 'info' }, 'Aucune activité enregistrée pour cet utilisateur.')));
        return;
      }

      const filtrees = activites.filter((a) => {
        if (filtreCat === 'toutes') return true;
        return normaliserCat(a.categorie).includes(filtreCat);
      });

      if (!filtrees.length) {
        zoneTableau.replaceChildren(
          el('section', { class: 'card' },
            el('p', { class: 'info' }, 'Aucune activité dans cette catégorie.')));
        return;
      }

      zoneTableau.replaceChildren(
        el('section', { class: 'card sc' },
          el('table', { class: 'plate' },
            enteteTableau(['Date', 'Catégorie', 'Résumé', 'Détail']),
            el('tbody', {}, ...filtrees.map((a) => el('tr', {},
              el('td', {}, formaterDateHeure(a.date)),
              el('td', {}, badgeCategorie(a.categorie)),
              el('td', {}, a.resume),
              el('td', {}, a.detail)))))));
      statut.textContent = `${nombre(filtrees.length)} événement(s) affiché(s)`;
    }

    async function charger() {
      if (utilisateurId == null || !Number.isFinite(Number(utilisateurId))) {
        statut.textContent = '';
        msg.textContent = 'Identifiant utilisateur manquant ou invalide.';
        return;
      }

      const courante = ++jeton;
      msg.replaceChildren();
      statut.textContent = 'Chargement de l\'activité…';
      zoneStats.replaceChildren();
      zoneTableau.replaceChildren();

      const { data, error } = await appeler(sb.rpc('get_activite_utilisateur', {
        p_utilisateur_id: Number(utilisateurId),
        p_limit: 100,
      }));
      if (!actif || courante !== jeton) return;

      statut.textContent = '';
      if (error) {
        activites = [];
        msg.textContent = 'Erreur lors du chargement de l\'activité : ' + (error.message ?? 'erreur inconnue');
        return;
      }

      activites = (Array.isArray(data) ? data : []).map((a) => ({
        date: a.horodatage ?? a.created_at ?? a.cree_le ?? a.date ?? null,
        categorie: String(a.categorie ?? a.type ?? 'Autre'),
        resume: String(a.resume ?? a.titre ?? a.action ?? '—'),
        detail: String(a.detail ?? a.description ?? '—'),
      }));
      const blocStatsAct = construireStatistiquesActivite(activites, CATEGORIES);
      if (blocStatsAct) zoneStats.replaceChildren(blocStatsAct);
      afficher();
    }

    content.replaceChildren(
      el('div', { class: 'top toolbar' },
        el('div', {},
          el('h1', {}, `Activité : ${nomAffiche}`),
          emailAffiche ? el('p', { class: 'info' }, emailAffiche) : null),
        el('button', { class: 'btn', type: 'button', onclick: charger }, 'Actualiser')),
      zoneStats,
      barreFiltres,
      msg,
      statut,
      zoneTableau);
    charger();
  }

  entrer();   // au démarrage : session restaurée depuis le coffre, sinon écran de connexion
})();
