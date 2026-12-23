# Dérive — Hack Sensoriel AR (Web)

Application web mobile *single-page* (100 % côté client, sans backend) permettant d'explorer la perturbation de l'atténuation sensorielle par altérations visuo-tactiles temps réel sur le flux caméra.

## Fonctionnalités (V2 — Niveaux 1, 2 & 3)

Pipeline WebGL2 modulaire à effets entièrement combinables :

### Niveau 1 — Transformations temporelles & géométriques
* **Micro-délai temporel (`Délai`)** : `0` à `800 ms` (pas `20 ms`, défaut `200 ms`) via *ring buffer* de textures et landmarks horodatés.
* **Inversions & Rotations (`Miroir`)** : `Miroir H`, `Miroir V`, `Rotation 180°`.
* **Décalage spatial & Zoom (`Décalage`)** : `Zoom 1.0x–2.0x` et `Offset X/Y -30% à +30%`.

### Niveau 2 — Effets optiques & perceptifs
* **Bras fantôme (`Fantôme`)** : persistance de traînée (`0–90 %`) via FBO *ping-pong* normalisé en framerate.
* **Stroboscope (`Strobo`)** : cadence réduite (`2–30 FPS`) par gel de frame et landmarks dans un FBO dédié.

### Niveau 3 — Vision par Ordinateur & RA (Bras/Main & Jambe/Pied)
* **Sélecteur `Bras / Main` ↔ `Jambe / Pied`** : disponible dès l'accueil et en cours de session ; adapte automatiquement les consignes, les libellés, le suivi IA et les avatars.
* **Main tierce / Pied tierce** :
  * Mode **Main** : suivi 21 points via **MediaPipe Hand Landmarker** + filtrage One-Euro (`Gant sombre`, `Cyber/Robot`, `Flou/Anonyme`).
  * Mode **Pied** : suivi jambe/cheville/talon/orteils via **MediaPipe Pose Landmarker** + repli automatique par suivi de mouvement en gros plan (`Chaussette sombre`, `Cyber/Robot`, `Flou/Anonyme`).
  * **Décalage spatial calibré en centimètres** (`-5.0` à `+5.0 cm`) avec effacement automatique du vrai membre si le fond est capturé.
* **Bras / Jambe invisible** : capture de fond instantanée ou retardateur `3s` mains libres, avec bascule **Gomme par mouvement** (différence YCbCr + flux GPU) et **Gomme IA** (masque main ou pied/tibia).

## Lancer localement

```bash
python3 -m http.server 4173
```

## Déploiement

Connecté à Vercel via GitHub :

* **`main`** → déploiement automatique en **production** : https://sensory-hack-ar.vercel.app
* **`dev`** → déploiement automatique en **préproduction (branch preview)** à chaque `git push origin dev`

Configuration des en-têtes (`Permissions-Policy`) dans [vercel.json](./vercel.json).
