// Faux Notion en mémoire pour les tests (pages, blocs, recherche, jeton).
export const PARENT = '11111111-1111-1111-1111-111111111111';
export const uuid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

/** Bloc de page pour les tests : titre (heading_2) ou case à cocher (to_do). */
export function bloc(id, type, texte, extra = {}) {
  return { id, type, has_children: false, [type]: { rich_text: [{ type: 'text', plain_text: texte, text: { content: texte } }], ...extra } };
}

/** Faux Notion en mémoire : pages (titre, parent, blocs) et les routes utilisées par le script. */
export function fauxNotion(pagesInitiales = [], { jetonValide = null, sansAfter = false } = {}) {
  let n = 100;
  const pages = new Map(pagesInitiales.map((p) => [p.id, { blocs: [], ...p }]));
  const appels = [];
  const json = (statut, corps) => new Response(JSON.stringify(corps), { status: statut });
  const pageApi = (p) => ({ object: 'page', id: p.id, url: `https://www.notion.so/${p.id.replace(/-/g, '')}`, parent: { page_id: p.parent },
    last_edited_time: p.modifie ?? '2026-01-01T00:00:00.000Z',
    properties: { title: { type: 'title', title: [{ plain_text: p.titre }] } } });
  const fetch = async (url, init) => {
    const u = new URL(url);
    const chemin = u.pathname.replace('/v1', '');
    const corps = init.body ? JSON.parse(init.body) : null;
    appels.push(`${init.method} ${chemin}`);
    if (jetonValide && init.headers?.Authorization !== `Bearer ${jetonValide}`) return json(401, { message: 'API token is invalid.' });
    if (chemin === '/users/me') return json(200, { object: 'user', name: 'Mon matin' });
    if (chemin === '/search') return json(200, { results: [...pages.values()].filter((p) => !corps.query || p.titre.includes(corps.query)).map(pageApi) });
    let m = /^\/pages\/(.+)$/.exec(chemin);
    if (m && init.method === 'GET') return pages.has(m[1]) ? json(200, pageApi(pages.get(m[1]))) : json(404, { message: 'Could not find page' });
    if (chemin === '/pages' && init.method === 'POST') {
      if (!pages.has(corps.parent.page_id)) return json(404, { message: 'Could not find page' });
      const p = { id: uuid(++n), parent: corps.parent.page_id, titre: corps.properties.title.title[0].text.content,
        blocs: corps.children.map((b) => ({ ...b, id: uuid(++n), has_children: false })) };
      pages.set(p.id, p);
      return json(200, pageApi(p));
    }
    // Ajout de blocs enfants (PATCH /blocks/{page}/children, `after` facultatif) : renvoie les seuls blocs créés.
    m = /^\/blocks\/(.+)\/children$/.exec(chemin);
    if (m && init.method === 'PATCH') {
      const p = pages.get(m[1]);
      if (!p) return json(404, { message: 'Could not find block' });
      const crees = corps.children.map((b) => ({ ...b, id: uuid(++n), has_children: false, archived: false }));
      for (const b of crees) {
        const t = b[b.type];
        if (t?.rich_text) t.rich_text = t.rich_text.map((r) => ({ ...r, plain_text: r.plain_text ?? r.text?.content }));
      }
      if (sansAfter && corps.after) return json(400, { message: 'body failed validation: after' });
      const i = corps.after ? p.blocs.findIndex((b) => b.id === corps.after) : -1;
      if (corps.after && i < 0) return json(404, { message: 'Could not find block to insert after' });
      p.blocs.splice(corps.after ? i + 1 : p.blocs.length, 0, ...crees);
      return json(200, { object: 'list', results: crees, has_more: false });
    }
    // Modification (texte, case cochée, archivage) et suppression (= archivage) d'un bloc.
    m = /^\/blocks\/([^/]+)$/.exec(chemin);
    if (m && (init.method === 'PATCH' || init.method === 'DELETE')) {
      const b = [...pages.values()].flatMap((p) => p.blocs).find((x) => x.id === m[1]);
      if (!b) return json(404, { message: 'Could not find block' });
      if (init.method === 'DELETE') b.archived = true;
      else {
        if (corps.archived !== undefined) b.archived = corps.archived;
        // Texte, couleur, case cochée : tout champ du contenu du bloc (to_do, heading_3…) est fusionné.
        const contenu = corps[b.type];
        if (contenu) {
          const rt = contenu.rich_text;
          Object.assign(b[b.type], contenu, rt ? { rich_text: rt.map((r) => ({ ...r, plain_text: r.text?.content })) } : {});
        }
      }
      return json(200, b);
    }
    if (m = /^\/blocks\/(.+)\/children$/.exec(chemin)) {
      const p = pages.get(m[1]);
      if (!p) return json(404, { message: 'Could not find block' });
      const enfants = [...pages.values()].filter((x) => x.parent === p.id).map((x) => ({ id: x.id, type: 'child_page', has_children: true, child_page: { title: x.titre } }));
      return json(200, { results: [...p.blocs.filter((b) => !b.archived), ...enfants], has_more: false });
    }
    return json(400, { message: `route inconnue ${chemin}` });
  };
  return { fetch, pages, appels };
}

