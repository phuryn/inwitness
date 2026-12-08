export interface Folder {
  id: string;
  parentId: string | null;
  name: string;
}

export function libraryName(raw: string) {
  const name = raw.trim();
  return name.length > 0 && name.length <= 255 && !/[\\/\p{Cc}]/u.test(name) ? name : null;
}

export function saveInFolder(selected: string | null | undefined, defaultFolder: string | null) {
  return selected === undefined ? defaultFolder : selected;
}

export function libraryHref(id: string | null) {
  return id === null ? "/library" : `/library/${encodeURIComponent(id)}`;
}

export function folderDestinations(folders: readonly Folder[], exclude?: string) {
  const foldersById = new Map(folders.map((folder) => [folder.id, folder]));
  const byParent = new Map<string | null, Folder[]>();
  for (const folder of folders) {
    const siblings = byParent.get(folder.parentId) ?? [];
    siblings.push(folder);
    byParent.set(folder.parentId, siblings);
  }
  const result: (Folder & { depth: number; path: string })[] = [];
  const queue = [{ id: null as string | null, depth: -1, path: "" }];
  while (queue.length) {
    const parent = queue.pop()!;
    if (parent.id === exclude) continue;
    if (parent.id !== null) {
      const folder = foldersById.get(parent.id)!;
      result.push({ ...folder, depth: parent.depth, path: parent.path });
    }
    const children = [...(byParent.get(parent.id) ?? [])].sort((a, b) => b.name.localeCompare(a.name));
    for (const folder of children) {
      queue.push({ id: folder.id, depth: parent.depth + 1, path: parent.path ? `${parent.path} / ${folder.name}` : folder.name });
    }
  }
  return result;
}
