# Règles de l'assistant des notes

L'assistant des notes (Accueil, voir `ARCHITECTURE.md`) lit des **règles** à chaque appel et les insère, comme des préférences de l'utilisateur, dans un bloc `<regles>` de chaque prompt, juste avant « Date et heure à Paris ». Les règles portent les habitudes (durées, trajets, priorités, vocabulaire) ; elles ne changent ni le format des réponses, ni les opérations possibles, ni les garde-fous du code (certitude, ids, dates, nombre de suppressions, jour identifiable).

## Deux sources

| Fichier | Contenu | Dans git ? |
| --- | --- | --- |
| `agents/assistant-regles.md` | règles génériques, sans donnée personnelle | oui |
| `<dossier des données>/assistant-regles.md` | tes règles personnelles | non (le dossier des données `data/` est ignoré) |

Le fichier personnel n'est jamais créé par l'appli au démarrage. Deux façons de l'écrire :

- à la main, dans le dossier des données (`data/` par défaut, `MONMATIN_DATA` sinon) ;
- dans Réglages, section « Assistant des notes », champ « Règles personnelles » (`PUT /api/reglages/assistant`). Un texte vide supprime le fichier.

Un exemple générique, à copier : `agents/assistant-regles.exemple.md`.

## Format

Du texte libre en français, en Markdown simple : une règle par ligne (puces conseillées). Rien n'est interprété par le code, le modèle lit les règles telles quelles.

- Les commentaires HTML `<!-- … -->` sont retirés (pratiques pour regrouper : `<!-- Durées -->`).
- Les balises `<regles>` et `</regles>` sont retirées (le fichier ne peut pas fermer le bloc du prompt).
- Le fichier est relu à chaque appel : une modification compte pour la note suivante, sans redémarrage.
- Plafonds : 6 000 caractères au total ; les règles personnelles gardent la priorité, tronquées à 3 000 caractères, et les règles génériques occupent le reste.

## Ce qu'on y met

- des durées : « une séance de lecture dure 1 h 30 » (sans cela, un événement dure 1 h, règle du code) ;
- des trajets : « compter 30 minutes après les cours ». L'assistant voit les plages fixes (cours, travail) des 8 prochains jours et le trajet usuel du programme (`TRAJET_MIN`, 30 min) ; la règle dit comment s'en servir ;
- des priorités : ce qui est `rappel`, `important` (défaut) ou `critique` ;
- des séries : « N jours de X » = une tâche par jour et par étape ;
- du vocabulaire : « la compta » désigne tel projet.

Ce qu'on n'y met pas : des consignes de format JSON, des identifiants, des secrets. Le dépôt est public : le fichier générique ne contient aucune information personnelle.
