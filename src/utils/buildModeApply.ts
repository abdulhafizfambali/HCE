import type { AgentProposal, LanguageId, WorkspaceFile } from '../types/ide';

export interface WorkspaceBatchApplyResult {
  nextFiles: Record<string, WorkspaceFile>;
  nextFolders: string[];
  nextWorkspaceName: string;
  deletedPaths: string[];
  filesToWriteToDisk: Array<{ path: string; content: string }>;
  pathsToDeleteFromDisk: string[];
  openedPaths: string[];
}

export function applyWorkspaceProposalsBatch(params: {
  currentFiles: Record<string, WorkspaceFile>;
  currentFolders: string[];
  currentWorkspaceName: string;
  suggestedWorkspaceName?: string;
  proposals: AgentProposal[];
  detectLanguage: (filePath: string) => LanguageId;
  now?: number;
}): WorkspaceBatchApplyResult {
  const now = params.now ?? Date.now();
  let nextFiles: Record<string, WorkspaceFile> = { ...params.currentFiles };
  const folderSet = new Set<string>(params.currentFolders);
  let nextWorkspaceName = params.currentWorkspaceName;
  let rootAlias = '';
  const deletedPathsSet = new Set<string>();
  const diskWriteMap = new Map<string, string>();
  const diskDeleteSet = new Set<string>();
  const openedPaths: string[] = [];

  if (!nextWorkspaceName && params.suggestedWorkspaceName) {
    const hasMutate = params.proposals.some(
      (p) => p.action !== 'delete' && p.action !== 'delete_bulk'
    );
    if (hasMutate) {
      nextWorkspaceName = params.suggestedWorkspaceName;
    }
  }

  const normalizeRel = (raw: string): string => {
    const trimmed = raw.replace(/^\/+|\/+$/g, '');
    if (rootAlias && trimmed.startsWith(`${rootAlias}/`)) {
      return trimmed.slice(rootAlias.length + 1);
    }
    return trimmed;
  };

  for (const proposal of params.proposals) {
    if (proposal.action === 'command') {
      continue;
    }

    if (proposal.action === 'delete_bulk') {
      if (proposal.deleteScope === 'all') {
        for (const p of Object.keys(nextFiles)) {
          deletedPathsSet.add(p);
          diskDeleteSet.add(p);
          diskWriteMap.delete(p);
        }
        nextFiles = {};
        folderSet.clear();
        continue;
      }

      const folderPrefix = normalizeRel(proposal.path ?? '');
      for (const p of Object.keys(nextFiles)) {
        if (p === folderPrefix || p.startsWith(`${folderPrefix}/`)) {
          delete nextFiles[p];
          deletedPathsSet.add(p);
          diskDeleteSet.add(p);
          diskWriteMap.delete(p);
        }
      }
      for (const fld of Array.from(folderSet)) {
        if (fld === folderPrefix || fld.startsWith(`${folderPrefix}/`)) {
          folderSet.delete(fld);
        }
      }
      continue;
    }

    if (proposal.action === 'delete') {
      const cleanDel = normalizeRel(proposal.path ?? '');
      if (cleanDel && nextFiles[cleanDel]) {
        delete nextFiles[cleanDel];
        deletedPathsSet.add(cleanDel);
        diskDeleteSet.add(cleanDel);
        diskWriteMap.delete(cleanDel);
      }
      continue;
    }

    if (proposal.action === 'rename') {
      const oldClean = normalizeRel(proposal.path ?? '');
      const newClean = normalizeRel(proposal.newPath || proposal.proposedContent || '');
      if (oldClean && newClean) {
        if (nextFiles[oldClean]) {
          const prevFile = nextFiles[oldClean];
          delete nextFiles[oldClean];
          nextFiles[newClean] = {
            ...prevFile,
            path: newClean,
            language: params.detectLanguage(newClean),
            lastModified: now,
          };
          deletedPathsSet.add(oldClean);
          diskDeleteSet.add(oldClean);
          diskDeleteSet.delete(newClean);
          diskWriteMap.delete(oldClean);
          diskWriteMap.set(newClean, prevFile.content);
          openedPaths.push(newClean);
        } else {
          for (const p of Object.keys(nextFiles)) {
            if (p.startsWith(`${oldClean}/`)) {
              const updatedPath = `${newClean}${p.slice(oldClean.length)}`;
              const prevFile = nextFiles[p];
              delete nextFiles[p];
              nextFiles[updatedPath] = {
                ...prevFile,
                path: updatedPath,
                language: params.detectLanguage(updatedPath),
                lastModified: now,
              };
              deletedPathsSet.add(p);
              diskDeleteSet.add(p);
              diskDeleteSet.delete(updatedPath);
              diskWriteMap.delete(p);
              diskWriteMap.set(updatedPath, prevFile.content);
            }
          }
          const updatedFolders = Array.from(folderSet).map((fld) =>
            fld === oldClean || fld.startsWith(`${oldClean}/`)
              ? `${newClean}${fld.slice(oldClean.length)}`
              : fld
          );
          folderSet.clear();
          updatedFolders.forEach((f) => folderSet.add(f));
        }
      }
      continue;
    }

    if (proposal.action === 'firebase_setup' && proposal.firebaseConfig) {
      const fb = proposal.firebaseConfig;
      const filesToWrite: Array<[string, string]> = [['firestore.rules', fb.firestoreRules]];
      if (fb.blueprintJson) filesToWrite.push(['firebase-blueprint.json', fb.blueprintJson]);
      if (fb.firebaseJson) filesToWrite.push(['firebase.json', fb.firebaseJson]);
      if (fb.firebasercJson) filesToWrite.push(['.firebaserc', fb.firebasercJson]);
      if (fb.configFilePath && fb.configFileContent) {
        filesToWrite.push([fb.configFilePath.replace(/^\/+/, ''), fb.configFileContent]);
      }
      if (fb.sdkInitPath && fb.sdkInitContent) {
        filesToWrite.push([fb.sdkInitPath.replace(/^\/+/, ''), fb.sdkInitContent]);
      }
      for (const [relPath, fileContent] of filesToWrite) {
        const parts = relPath.split('/');
        for (let i = 1; i < parts.length; i++) {
          folderSet.add(parts.slice(0, i).join('/'));
        }
        const existing = nextFiles[relPath];
        nextFiles[relPath] = {
          path: relPath,
          content: fileContent,
          originalContent: existing ? existing.originalContent : fileContent,
          language: params.detectLanguage(relPath),
          lastModified: now,
        };
        diskDeleteSet.delete(relPath);
        diskWriteMap.set(relPath, fileContent);
      }
      openedPaths.push('firestore.rules');
      continue;
    }

    if (proposal.action === 'create_folder') {
      const cleanFolder = (proposal.path ?? '').replace(/^\/+|\/+$/g, '');
      if (cleanFolder) {
        if (proposal.isWorkspaceRoot) {
          const rootName = cleanFolder.split('/')[0];
          nextWorkspaceName = rootName;
          if (!rootAlias && (Object.keys(params.currentFiles).length === 0 || !params.currentWorkspaceName || params.currentWorkspaceName === rootName)) {
            rootAlias = rootName;
          }
        } else {
          const normalizedFolder = normalizeRel(cleanFolder);
          if (normalizedFolder && normalizedFolder !== rootAlias) {
            const parts = normalizedFolder.split('/');
            for (let i = 1; i <= parts.length; i++) {
              folderSet.add(parts.slice(0, i).join('/'));
            }
          }
        }
      }
      continue;
    }

    const cleanPath = normalizeRel(proposal.path ?? '');
    if (!cleanPath) continue;
    const pathParts = cleanPath.split('/');
    for (let i = 1; i < pathParts.length; i++) {
      folderSet.add(pathParts.slice(0, i).join('/'));
    }
    const existing = nextFiles[cleanPath];
    nextFiles[cleanPath] = {
      path: cleanPath,
      content: proposal.proposedContent,
      originalContent: existing ? existing.originalContent : proposal.proposedContent,
      language: params.detectLanguage(cleanPath),
      lastModified: now,
    };
    deletedPathsSet.delete(cleanPath);
    diskDeleteSet.delete(cleanPath);
    diskWriteMap.set(cleanPath, proposal.proposedContent);
    openedPaths.push(cleanPath);
  }

  return {
    nextFiles,
    nextFolders: Array.from(folderSet).sort(),
    nextWorkspaceName,
    deletedPaths: Array.from(deletedPathsSet),
    filesToWriteToDisk: Array.from(diskWriteMap.entries()).map(([p, content]) => ({
      path: p,
      content,
    })),
    pathsToDeleteFromDisk: Array.from(diskDeleteSet),
    openedPaths,
  };
}
