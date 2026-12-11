// Refus d'une action par les garde-fous du code : le message (en français) est montré à l'utilisateur.
export class Refus extends Error {}

export const refuser = (message) => { throw new Refus(message); };
