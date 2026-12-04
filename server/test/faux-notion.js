// Faux Notion en mémoire pour les tests (pages, blocs, recherche, jeton).
export const PARENT = '11111111-1111-1111-1111-111111111111';
export const uuid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

/** Faux Notion en mémoire : pages (titre, parent, blocs) et les routes utilisées par le script. */
export function fauxNotion(pagesInitiales = [], { jetonValide = null } = {}) {
  let n = 100;
  const pages = new Map(pagesInitiales.map((p) => [p.id, { blocs: [], ...p }]));
  const appels = [];
  const json = (statut, corps) => new Response(JSON.stringify(corps), { status: statut });
  const pageApi = (p) => ({ object: 'page', id: p.id, url: `https://www.notion.so/${p.id.replace(/-/g, '')}`, parent: { page_id: p.parent },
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
    m = /^\/blocks\/(.+)\/children$/.exec(chemin);
    if (m) {
      const p = pages.get(m[1]);
      if (!p) return json(404, { message: 'Could not find block' });
      const enfants = [...pages.values()].filter((x) => x.parent === p.id).map((x) => ({ id: x.id, type: 'child_page', has_children: true, child_page: { title: x.titre } }));
      return json(200, { results: [...p.blocs, ...enfants], has_more: false });
    }
    return json(400, { message: `route inconnue ${chemin}` });
  };
  return { fetch, pages, appels };
}

