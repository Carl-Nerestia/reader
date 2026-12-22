// 아이폰 안의 저장소: books(기록), files(원본 바이트), kv(설정)
let opening;
const open = () => opening ??= new Promise((ok, no) => {
  const r = indexedDB.open('txt-reader', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('books', { keyPath: 'id' });
    r.result.createObjectStore('files');
    r.result.createObjectStore('kv');
  };
  r.onsuccess = () => {
    r.result.onclose = () => { opening = undefined; };
    ok(r.result);
  };
  r.onerror = () => { opening = undefined; no(r.error); };
});

async function run(stores, mode, work) {
  const db = await open();
  return new Promise((ok, no) => {
    const t = db.transaction(stores, mode);
    const req = work(t);
    t.oncomplete = () => ok(req?.result);
    t.onerror = t.onabort = () => no(t.error || new Error('저장하지 못했어요.'));
  });
}

export const allBooks = () => run(['books'], 'readonly', t => t.objectStore('books').getAll());
export const putBook = b => run(['books'], 'readwrite', t => { t.objectStore('books').put(b); });
export const addFile = (b, bytes) => run(['books', 'files'], 'readwrite', t => {
  t.objectStore('files').put(bytes, b.id);
  t.objectStore('books').put(b);
});
export const removeFile = b => run(['books', 'files'], 'readwrite', t => {
  t.objectStore('files').delete(b.id);
  t.objectStore('books').put(b);
});
export const getFile = id => run(['files'], 'readonly', t => t.objectStore('files').get(id));
export const getKv = k => run(['kv'], 'readonly', t => t.objectStore('kv').get(k));
export const setKv = (k, v) => run(['kv'], 'readwrite', t => { t.objectStore('kv').put(v, k); });
