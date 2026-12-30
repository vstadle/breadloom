# BreadLoom

Éditeur de schémas électriques dans le navigateur (React, TypeScript, SVG). Deux vues du même circuit : « Schéma »
(symboles normalisés) et « Câblage » (vrais composants sur breadboard). Une modification dans l'une est reportée dans l'autre. Pas de compte ni de serveur : les schémas
sont enregistrés dans le navigateur. Le bouton « Exporter » donne un PDF A4, une image PNG ou SVG de la vue affichée, et une copie
de sécurité `.json` qui se rouvre avec « Mes schémas », « Ouvrir un fichier ». Il donne aussi un schéma `.kicad_sch` pour KiCad 8 ou plus récent, symboles inclus. Le circuit est contrôlé en continu : courts-circuits,
5 V sur une broche 3,3 V, adresses I2C identiques, modules non alimentés… Un clic sur une alerte montre l'endroit, « Ignorer » la fait taire.
« Simuler » calcule les tensions et les courants en continu et allume les LED : chaque GPIO se règle sur haut, bas ou entrée, et un clic
actionne les boutons. Les valeurs sont typiques ; les composants sans modèle électrique sont listés. Pour une LED éteinte, le panneau dit pourquoi et propose de l'allumer.
Des calques séparent un circuit en morceaux, à montrer seuls ou avec le reste en transparence. Des fils groupés se déplacent d'un bloc.
Pendant la simulation, le courant circule dans les fils, dans son sens et selon sa force. Les animations suivent le réglage du système et se coupent dans l'aide.
Tout se dessine aussi sans souris (touche `?` pour les raccourcis), et le thème, clair ou sombre, suit celui du système.

```bash
pnpm install
pnpm dev        # http://localhost:5173
```

| Commande | Rôle |
| :--- | :--- |
| `pnpm typecheck`, `pnpm lint` | Types et règles de code |
| `pnpm test` | Tests de calcul ; la simulation est comparée à ngspice, et l'export à KiCad, s'ils sont installés |
| `pnpm e2e`, `pnpm e2e:firefox` | Tests dans le Chrome ou le Firefox installé |
| `pnpm build` | Version de production dans `dist/` |

## Organisation

- `src/core/` : modèle et calculs, sans React. `nets.ts` est la seule définition de « relié ».
- `src/catalog/` : composants, dessinés sous forme de données.
- `src/parts/` : cartes et modules (ESP32, Pico, RC522…), chacun décrit au même endroit avec ses sources.
- `src/motion/` : animations. Règles et rythmes dans `motion.ts` ; tout est immédiat quand elles sont coupées.
- `src/editor/`, `src/ui/` : feuille de dessin et interface. `cursor.ts` gère la feuille au clavier.
- `src/wiring/` : vue Câblage. `footprints.ts` (pattes des vrais composants), `nets.ts` (ce que la plaque et les fils
  relient), `sync.ts` (accord entre les deux vues), `art.tsx` (dessins).
- `src/layers/` : calques et groupes de fils (`groups.ts`). `seen.ts` dit ce qui est visible, caché ou transparent ; le circuit, lui, reste entier.
- `src/checks/issues.ts` : détection d'erreurs, une fonction par famille de règles.
- `src/simulation/` : tensions et courants. `solver.ts` (calcul), `models.ts` (valeurs des composants), `simulate.ts` (du schéma au calcul).
- `src/store/` : état, historique, sauvegarde.
- `src/export/` : fichiers PDF, PNG et SVG. `drawing.tsx` reprend le dessin de l'écran, `page.ts` calcule la page et les crédits.
  `kicad.ts` écrit le schéma pour KiCad.
- `src/library/` : recherche dans la bibliothèque, lecture des composants Fritzing (`convert.ts`), import de fichiers `.fzpz`.
- `src/examples/plantgpt.ts` : nœud capteur Plant-GPT.

## Bibliothèque de composants

`public/library/` contient plus de 2 300 composants illustrés, tirés des bibliothèques Fritzing et Adafruit (licence
CC BY-SA 3.0, voir `public/library/README.md`). Pour la mettre à jour, télécharge les deux dépôts puis lance :

```bash
node tools/build-library.ts <dossier fritzing-parts> <dossier Fritzing-Library>   # environ 1 minute, avec Chrome
```

Les composants de base et les modules de `src/catalog/` sont dessinés pour ce projet et ne dépendent pas de cette licence.

Les schémas sont rangés par adresse : garde le port 5173, sinon le navigateur ne les retrouve pas.

## Licence

- Code : licence MIT, voir [`LICENSE`](LICENSE).
- Police Barlow de `src/export/fonts/` : SIL Open Font License, voir [`OFL.txt`](src/export/fonts/OFL.txt).
- Dessins de `public/library/` : CC BY-SA 3.0, voir [`public/library/README.md`](public/library/README.md). La licence MIT ne
  les couvre pas.
