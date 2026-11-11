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

  function majBadge(total) {
    if (!badgeMessages) return;
    badgeMessages.hidden = total === 0;
    badgeMessages.textContent = total > 99 ? '99+' : String(total);
    badgeMessages.title = `${total} message${total > 1 ? 's' : ''} non lu${total > 1 ? 's' : ''}`;
  }

  function majBadgeIndisponible() {
    if (!badgeMessages) return;
    badgeMessages.hidden = false;
    badgeMessages.textContent = '!';
    badgeMessages.title = 'Nombre de messages non lus indisponible';
  }

  async function chargerBadge() {
    const generation = generationBadge;
    const { data, error } = await appeler(sb.from('conversations').select('non_lus_admin'));
    if (generation !== generationBadge) return;
    if (error) { majBadgeIndisponible(); return; }
    majBadge((data ?? []).reduce((somme, c) => somme + Number(c.non_lus_admin ?? 0), 0));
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
    const content = el('main', { class: 'main' });
    const vues = { 'Tableau de bord': vueTableauDeBord, 'Pharmacies': vuePharmacies, 'Messages': vueMessages, 'Médicaments': vueMedicaments, 'Abonnements': vueAbonnements, 'Statistiques': vueStatistiques, 'Analyses': vueAnalyses, 'Journal d\'audit': vueAudit };
    const boutons = {};
    const side = el('nav', { class: 'side' }, el('p', { class: 'brand' }, 'Mediskip Admin'));
    function aller(nom, options) {
      arreterEcran();
      arreterEcran = () => {};
      detruireGraphiques();
      for (const [n, b] of Object.entries(boutons)) b.classList.toggle('on', n === nom);
      vues[nom](content, aller, options);
    }
    for (const nom of ['Tableau de bord', 'Pharmacies', 'Messages', 'Médicaments', 'Abonnements', 'Statistiques', 'Analyses', 'Journal d\'audit']) {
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
        arreterEcran();
        arreterEcran = () => {};
        await arreterBadge();
        await sb.auth.signOut();
        showLogin();
      } }, 'Se déconnecter'));
    show(el('div', { class: 'app' }, side, content));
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
              el('td', {}, l.table_name ?? '—'));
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
    const msg = el('p', { class: 'msg' });
    const search = el('input', { placeholder: 'Nom ou ville', oninput: draw });
    const statut = el('select', { onchange: draw },
      el('option', { value: '' }, 'Tous'),
      el('option', { value: 'en_attente' }, 'En attente'),
      el('option', { value: 'actif' }, 'Actif'),
      el('option', { value: 'suspendu' }, 'Suspendu'));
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
      const { data, error } = await sb.from('pharmacies').update(patch).eq('id', id).select('id');
      if (error) { msg.textContent = 'Modification refusée : ' + error.message; return; }
      if (!data || data.length === 0) {
        msg.textContent = 'Aucune ligne modifiée : droits insuffisants ou règle de la base';
        return;
      }
      await charger();   // le journal d'audit est rempli par la base, pas par ce code
    }

    async function supprimerFiche(p) {
      msg.className = 'msg';
      msg.textContent = '';
      const { data, error } = await sb.from('pharmacies').delete().eq('id', p.id).select('id');
      if (error) {
        if (error.code === '23503') {
          msg.textContent = 'Cette fiche est encore référencée ailleurs (horaires, gardes ou fermetures à retirer d\'abord)';
        } else {
          msg.textContent = error.message;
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
      const duree = el('select', { required: '' },
        el('option', { value: '' }, 'Choisir une durée'),
        ...[1, 3, 6, 12].map((m) => el('option', { value: String(m) }, `${m} mois`)));
      return el('form', { class: 'form', onsubmit: (e) => {
        e.preventDefault();
        if (!duree.reportValidity()) return;
        const expire = ecrire(ajouterMois(debutJour(), Number(duree.value)));
        modifier(p.id, { statut: 'actif', visible: true, abonnement_expire_le: expire });
      } },
      champ('Nom', fiche.nom),
      champ('Ville', fiche.ville),
      champ('Téléphone', fiche.telephone),
      champ('Latitude', fiche.latitude),
      champ('Longitude', fiche.longitude),
      champ('Emplacement', fiche.emplacement),
      el('label', {}, 'Durée d\'abonnement', duree),
      el('button', { class: 'btn pri', type: 'submit' }, 'Confirmer la validation'));
    }

    function lignePharmacie(p) {
      const supprimable = (p.statut === 'en_attente' || p.statut === 'suspendu') && !p.visible;
      const panneaux = [];

      function basculer(panneau) {
        for (const autre of panneaux) if (autre !== panneau) autre.hidden = true;
        panneau.hidden = !panneau.hidden;
        return !panneau.hidden;
      }

      let ouvrirValidation = null;
      if (p.statut === 'en_attente') {
        const cellule = el('td', { colspan: '6' });
        const panneau = el('tr', { class: 'det', hidden: '' }, cellule);
        let charge = false;
        ouvrirValidation = async () => {
          const ouvert = basculer(panneau);
          if (!ouvert || charge) return;
          charge = true;
          cellule.replaceChildren(el('p', { class: 'info' }, 'Chargement…'));
          const { data, error } = await sb.from('pharmacies')
            .select('nom, ville, telephone, latitude, longitude, emplacement')
            .eq('id', p.id).limit(1);
          if (error) {
            charge = false;
            cellule.replaceChildren(el('p', { class: 'info' }, 'Lecture refusée : ' + error.message));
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
        const cellule = el('td', { colspan: '6' });
        const zone = el('div');
        const panneau = el('tr', { class: 'det', hidden: '' }, cellule);
        cellule.append(
          champ('Nom', p.nom),
          champ('Ville', p.ville),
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
          const saisie = el('input', { 'aria-label': 'Nom exact de la pharmacie', autocomplete: 'off' });
          const bouton = el('button', { class: 'btn er', type: 'submit', disabled: '' }, 'Supprimer définitivement');
          saisie.addEventListener('input', () => {
            bouton.disabled = !p.nom || saisie.value.trim() !== p.nom;
          });
          zone.replaceChildren(...compteurs,
            el('form', { class: 'form', onsubmit: (e) => {
              e.preventDefault();
              if (bouton.disabled) return;
              if (!confirm('Cette action est irréversible.')) return;
              bouton.disabled = true;
              supprimerFiche(p);
            } },
            el('label', {}, 'Tape le nom exact de la pharmacie pour confirmer', saisie),
            bouton));
        }

        ouvrirSuppression = async () => {
          const ouvert = basculer(panneau);
          if (ouvert) await verifierLiens();
        };
        panneaux.push(panneau);
      }

      const boutons = [];
      if (p.statut === 'en_attente') {
        boutons.push(
          el('button', { class: 'btn', onclick: ouvrirValidation }, 'Valider'),
          el('button', { class: 'btn', onclick: () => {
            if (confirm(`Refuser « ${p.nom} » ? Elle sera suspendue et masquée.`)) {
              modifier(p.id, { statut: 'suspendu', visible: false });
            }
          } }, 'Refuser'));
      } else {
        boutons.push(
          p.statut === 'actif' && !p.visible && !abonnementValide(p)
            ? el('button', { class: 'lien', onclick: () => aller('Abonnements') }, 'Définir l\'abonnement')
            : el('button', { class: 'btn', onclick: () => modifier(p.id, { visible: !p.visible }) },
                p.visible ? 'Masquer' : 'Rendre visible'),
          p.statut === 'actif'
            ? el('button', { class: 'btn', onclick: () => {
                if (confirm(`Suspendre « ${p.nom} » ? Elle sera aussi masquée.`)) modifier(p.id, { statut: 'suspendu', visible: false });
              } }, 'Suspendre')
            : el('button', { class: 'btn', onclick: () => modifier(p.id, { statut: 'actif' }) }, 'Réactiver'));
      }
      if (supprimable) {
        boutons.push(el('button', { class: 'btn er', onclick: ouvrirSuppression }, 'Supprimer'));
      }

      const ligne = el('tr', {},
        el('td', {}, p.nom ?? '—'),
        el('td', {}, p.ville ?? '—'),
        el('td', {}, badgeStatut(p)),
        el('td', {}, p.visible ? 'Oui' : 'Non'),
        el('td', {}, abonnement(p.abonnement_expire_le)),
        el('td', {}, el('div', { class: 'acts' }, ...boutons)));

      return [ligne, ...panneaux];
    }

    function draw() {
      const q = search.value.trim().toLowerCase();
      const lignes = rows.filter((p) =>
        (!statut.value || p.statut === statut.value) &&
        (!q || `${p.nom ?? ''} ${p.ville ?? ''}`.toLowerCase().includes(q)));
      tbody.replaceChildren(...lignes.flatMap(lignePharmacie));
    }

    async function charger() {
      const { data, error } = await sb.from('pharmacies')
        .select('id, nom, ville, telephone, statut, visible, abonnement_expire_le, created_at').order('nom');
      if (error) {
        msg.className = 'msg';
        msg.textContent = 'Lecture refusée : ' + error.message;
        return;
      }
      rows = data; draw();
    }

    content.replaceChildren(
      el('div', { class: 'top' }, el('h1', {}, 'Pharmacies')),
      el('div', { class: 'bar' }, el('label', {}, 'Recherche', search), el('label', {}, 'Statut', statut)),
      msg,
      el('section', { class: 'card sc' }, el('table', {},
        el('thead', {}, el('tr', {}, ...['Nom', 'Ville', 'Statut', 'Visible', 'Abonnement expire le', 'Actions'].map((h) => el('th', {}, h)))),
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
      if (!confirm(`Supprimer « ${p.nom} » ?`)) return;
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

    const onglets = {
      demande: ['Demande', ongletDemande],
      prix: ['Prix', ongletPrix],
      territoire: ['Territoire', ongletTerritoire],
      abonnements: ['Abonnements', ongletAbonnements],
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
    let rows = [];
    let pharmacies = new Map();
    let idActive = null;
    let messages = [];
    let ids = new Set();
    let tampon = [];
    let generation = 0;
    let chargementFil = false;
    let envoi = false;
    let canal = null;
    let active = true;

    const msg = el('p', { class: 'msg' });
    const erreurTempsReel = el('div', { class: 'msg temps-reel', hidden: '' });
    const recherche = el('input', { placeholder: 'Nom de pharmacie', oninput: dessinerListe });
    const filtre = el('input', { type: 'checkbox', onchange: dessinerListe });
    const conversationsBox = el('div', { class: 'conversations' });
    const entete = el('div', { class: 'messages-entete' });
    const fil = el('div', { class: 'messages-thread' });
    const erreurFil = el('p', { class: 'msg' });
    const saisie = el('textarea', {
      maxlength: '2000', rows: '2', placeholder: 'Écrire un message…',
      'aria-label': 'Message à envoyer',
    });
    const compteur = el('span', { class: 'compteur' }, '0 / 2000');
    const boutonEnvoyer = el('button', { class: 'btn pri', type: 'submit', disabled: '' }, 'Envoyer');
    const composeur = el('form', {
      class: 'composeur', hidden: '',
      onsubmit: (e) => { e.preventDefault(); envoyer(); },
    }, saisie, el('div', { class: 'composeur-actions' }, compteur, boutonEnvoyer));

    const choixPharmacie = el('select', { 'aria-label': 'Pharmacie' });
    const zoneNouvelle = el('div', { class: 'bar', hidden: '' },
      el('label', {}, 'Pharmacie', choixPharmacie),
      el('button', { class: 'btn pri', type: 'button', onclick: ouvrirNouvelle }, 'Ouvrir la conversation'));

    const conversationCourante = () => rows.find((r) => r.id === idActive) ?? null;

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
      boutonEnvoyer.disabled = envoi || saisie.value.trim() === '';
    }

    function dessinerListe() {
      const q = recherche.value.trim().toLowerCase();
      const affichees = rows.filter((c) =>
        (!q || (c.nom ?? '').toLowerCase().includes(q)) &&
        (!filtre.checked || Number(c.non_lus_admin) > 0));
      if (!affichees.length) {
        conversationsBox.replaceChildren(el('p', { class: 'messages-vide' },
          rows.length ? 'Aucune conversation ne correspond.' : 'Aucune conversation.'));
        return;
      }
      conversationsBox.replaceChildren(...affichees.map((c) => {
        const nonLus = Number(c.non_lus_admin ?? 0);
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
          el('span', { class: 'conv-date' }, etiquetteListe(c.dernier_message_at))),
        el('span', { class: 'conv-ville' }, c.ville || 'Ville non renseignée'));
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
      composeur.hidden = !c;
      if (!c) {
        fil.replaceChildren(el('p', { class: 'messages-vide' }, 'Sélectionne une conversation ou en ouvre une nouvelle.'));
        return;
      }
      if (!messages.length) {
        fil.replaceChildren(el('p', { class: 'messages-vide' }, 'Aucun message. Écris le premier.'));
        return;
      }
      fil.replaceChildren(...messages.map((m) => el('div', {
        class: 'message ' + (m.auteur_role === 'admin' ? 'message--admin' : 'message--pharmacie'),
      },
      el('span', { class: 'message-meta' },
        `${m.auteur_role === 'admin' ? 'Administration' : 'Pharmacie'} · ${heure(m.cree_le)}`),
      el('p', { class: 'message-texte' }, m.contenu))));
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
          .select('id, conversation_id, auteur_id, auteur_role, contenu, cree_le, lu_le')
          .eq('conversation_id', conv.id)
          .order('cree_le', { ascending: true })
          .order('id', { ascending: true })
          .range(debut, debut + 999));
        if (gen !== generation) return;
        if (error) {
          chargementFil = false;
          erreurFil.textContent = 'Lecture refusée : ' + error.message;
          fil.replaceChildren(el('p', { class: 'messages-vide' }, 'Fil indisponible.'));
          return;
        }
        tous.push(...(data ?? []));
        if (!data || data.length < 1000) break;
      }
      messages = tous;
      ids = new Set(messages.map((m) => m.id));
      for (const m of tampon) {
        if (ids.has(m.id)) continue;
        ids.add(m.id);
        messages.push(m);
      }
      tampon = [];
      chargementFil = false;
      messages.sort((a, b) => new Date(a.cree_le) - new Date(b.cree_le));
      dessinerFil(true);
      if (messages.some((m) => m.auteur_role === 'pharmacie' && m.lu_le == null)) marquerLues(conv.id);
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

    async function marquerLues(id) {
      const { error } = await appeler(sb.rpc('marquer_lues', { p_conversation_id: id }));
      if (!active) return;
      if (error) {
        msg.className = 'msg';
        msg.textContent = 'Marquage lu refusé : ' + error.message;
        return;
      }
      const c = rows.find((r) => r.id === id);
      if (c) { c.non_lus_admin = 0; dessinerListe(); }
    }

    async function ouvrirConversation(c) {
      idActive = c.id;
      msg.className = 'msg';
      msg.textContent = '';
      saisie.value = '';
      majCompteur();
      dessinerListe();
      await Promise.all([chargerFil(c), marquerLues(c.id)]);
      saisie.focus();
    }

    async function envoyer() {
      const c = conversationCourante();
      if (!c || envoi) return;
      const contenu = saisie.value.trim();
      if (!contenu) { saisie.focus(); return; }
      envoi = true;
      boutonEnvoyer.disabled = true;
      msg.className = 'msg';
      msg.textContent = '';

      const { data, error } = await appeler(sb.from('messages')
        .insert({ conversation_id: c.id, contenu })
        .select('id, conversation_id, auteur_id, auteur_role, contenu, cree_le, lu_le'));
      envoi = false;
      if (error) {
        msg.textContent = 'Envoi refusé : ' + error.message;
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
        msg.textContent = 'Lecture refusée : ' + error.message;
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
        .select('id, pharmacie_id, dernier_message_at, non_lus_admin, non_lus_pharmacie, cree_le')
        .order('dernier_message_at', { ascending: false, nullsFirst: false }));
      if (!active) return false;
      if (error) {
        msg.className = 'msg';
        msg.textContent = 'Lecture refusée : ' + error.message;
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
      if (error) { msg.textContent = 'Ouverture refusée : ' + error.message; return; }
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
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      envoyer();
    });

    arreterEcran = () => {
      active = false;
      generation++;
      chargementFil = false;
      tampon = [];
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
          fil,
          erreurFil,
          composeur)));

    dessinerFil(false);
    abonner();
    (async () => {
      if (!(await chargerPharmacies())) return;
      await chargerConversations();
    })();
  }

  // ---------- Écran Journal d'audit ----------
  function vueAudit(content) {
    const msg = el('p', { class: 'msg' });
    const LIB = { INSERT: ['Création', 'ok'], UPDATE: ['Modification', 'wa'], DELETE: ['Suppression', 'er'] };
    const tables = ['pharmacies', 'medicaments', 'offres', 'pharmacie_horaires', 'pharmacie_fermetures', 'pharmacie_gardes'];
    const tableSel = el('select', { onchange: charger }, el('option', { value: '' }, 'Toutes'), ...tables.map((t) => el('option', { value: t }, t)));
    const actionSel = el('select', { onchange: charger }, el('option', { value: '' }, 'Toutes'),
      ...Object.entries(LIB).map(([k, [l]]) => el('option', { value: k }, l)));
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
        el('td', {}, l.table_name),
        el('td', {}, l.row_id ?? '—'),
        el('td', {}, el('button', { class: 'btn', onclick: () => { det.hidden = !det.hidden; } }, 'Détails')));
      return [main, det];
    }

    async function charger() {
      msg.textContent = '';
      let q = sb.from('audit_log').select('*').order('created_at', { ascending: false }).limit(200);
      if (tableSel.value) q = q.eq('table_name', tableSel.value);
      if (actionSel.value) q = q.eq('action', actionSel.value);
      const { data, error } = await q;
      if (error) { msg.textContent = 'Lecture refusée : ' + error.message; return; }
      tbody.replaceChildren(...data.flatMap(lignes));
      if (!data.length) msg.textContent = 'Aucune action enregistrée.';
    }

    content.replaceChildren(
      el('div', { class: 'top' }, el('h1', {}, 'Journal d\'audit'), el('button', { class: 'btn', onclick: charger }, 'Actualiser')),
      el('div', { class: 'bar' }, el('label', {}, 'Table', tableSel), el('label', {}, 'Action', actionSel)),
      msg,
      el('section', { class: 'card sc' }, el('table', {},
        el('thead', {}, el('tr', {}, ...['Date', 'Acteur', 'Action', 'Table', 'Ligne n°', ''].map((h) => el('th', {}, h)))),
        tbody)));
    charger();
  }

  entrer();   // au démarrage : session restaurée depuis le coffre, sinon écran de connexion
})();
