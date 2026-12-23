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

### Niveau 3 — Vision par Ordinateur & RA
* **Main tierce (`Main tierce`)** : suivi de main 21 points côté client via **MediaPipe Hand Landmarker** (chargement paresseux + filtrage One-Euro) avec 3 styles (`Gant sombre`, `Cyber/Robot`, `Flou/Anonyme` GPU) et **décalage spatial calibré en centimètres** (`-5.0` à `+5.0 cm` selon la largeur de paume) avec effacement automatique de la vraie main si le fond est capturé.
* **Bras invisible (`Bras invisible`)** : capture de fond instantanée ou par retardateur `3s` mains libres, avec bascule entre **Gomme par mouvement** (différence YCbCr tolérante aux ombres + accumulateur de flux inter-frame GPU) et **Gomme IA** (masque de silhouette MediaPipe adouci).

## Lancer localement

```bash
python3 -m http.server 4173
```

## Déploiement

Connecté à Vercel via GitHub :

* **`main`** → déploiement automatique en **production** : https://sensory-hack-ar.vercel.app
* **`dev`** → déploiement automatique en **préproduction (branch preview)** à chaque `git push origin dev`

Configuration des en-têtes (`Permissions-Policy`) dans [vercel.json](./vercel.json).
