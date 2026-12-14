# Règles de l'assistant des notes (génériques)

Ce fichier est lu à chaque note et injecté dans les prompts (bloc `<regles>`). Il ne contient que des habitudes de bon sens, aucune donnée personnelle.
Les règles personnelles se mettent ailleurs (voir `docs/ASSISTANT-REGLES.md`).

- Une intention future sans jour identifiable (« je vais à la salle après les cours », envoyé quand les cours du jour sont finis) est un récit : domaine `memoire`, rien n'est créé. Ne devine jamais un jour.
- « Après les cours », « après le travail » : à partir de la fin de la dernière plage fixe du jour (cours, travail), d'après les plages fixes fournies, sur le jour dit ou, sans jour dit, aujourd'hui seulement si cette plage n'est pas encore terminée.
- Une plage de travail « inconnue » n'est pas un repos : ne rien en déduire.
- Quand une demande donne un nombre d'unités (« 5 jours de montage », « 3 chapitres »), crée une tâche par unité (et par étape si plusieurs étapes sont citées), pas une seule tâche globale.
- Un projet regroupe des tâches : « ajoute un projet X où je dois… » crée le projet puis ses tâches, liées à lui. Une tâche existante au même nom que le projet n'est pas modifiée : on la signale.
- « Rajoute », « ajoute », « note » créent ; ils ne terminent ni ne modifient une tâche existante.
- Une tâche sans urgence annoncée est « important » par défaut ; « critique » seulement pour un rendu ou une échéance proche.
- Un événement sans durée dite dure une heure, sauf règle personnelle contraire.
