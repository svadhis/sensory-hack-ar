# Dérive — Hack Sensoriel AR (Web)

Application web mobile *single-page* (100 % côté client, sans backend) permettant d'explorer la perturbation de l'atténuation sensorielle par altérations visuo-tactiles temps réel sur le flux caméra.

## Fonctionnalités (V1 — Niveaux 1 & 2)

Pipeline WebGL2 modulaire à effets combinables :

* **Micro-délai temporel (`Délai`)** : `0` à `800 ms` (pas `20 ms`, défaut `200 ms`) via *ring buffer* de textures horodatées.
* **Inversions & Rotations (`Miroir`)** : `Miroir H`, `Miroir V`, `Rotation 180°`.
* **Décalage spatial & Zoom (`Décalage`)** : `Zoom 1.0x–2.0x` et `Offset X/Y -30% à +30%`.
* **Bras fantôme (`Fantôme`)** : persistance de traînée (`0–90 %`) via FBO *ping-pong* normalisé en framerate.
* **Stroboscope (`Strobo`)** : cadence réduite (`2–30 FPS`) par gel de frame dans un FBO dédié.
* **Ergonomie mobile Android** : verrouillage scroll (`100dvh`, `touch-action: none`), Screen Wake Lock, switch caméra avant/arrière, bandeau rétractable, mode immersif et mode simulation sans caméra.

## Lancer localement

```bash
python3 -m http.server 4173
```

## Déploiement

Prêt pour un déploiement statique HTTPS sur Vercel ([vercel.json](./vercel.json)).
