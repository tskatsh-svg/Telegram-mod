// IndexedDB: проекты (JSON) и медиафайлы (Blob)
let dbp;
const db = () => dbp ||= new Promise((res, rej) => {
  const r = indexedDB.open('nge', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('projects', { keyPath: 'id' }); r.result.createObjectStore('assets'); };
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), req = fn(t.objectStore(store));
    t.oncomplete = () => res(req && req.result);
    t.onerror = t.onabort = () => rej(t.error);
  });
}
export const saveProject = p => tx('projects', 'readwrite', s => s.put(p));
export const listProjects = async () => (await tx('projects', 'readonly', s => s.getAll())).sort((a, b) => b.updated - a.updated);
export const putAsset = (id, blob) => tx('assets', 'readwrite', s => s.put(blob, id));
export const getAsset = id => tx('assets', 'readonly', s => s.get(id));
export async function removeProject(id) {
  await tx('projects', 'readwrite', s => s.delete(id));
  const used = new Set((await listProjects()).flatMap(p => Object.keys(p.assets)));
  const keys = await tx('assets', 'readonly', s => s.getAllKeys());
  for (const k of keys) if (!used.has(k)) await tx('assets', 'readwrite', s => s.delete(k));
}
