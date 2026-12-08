export const DOCUMENT_BUCKET = "agreement-documents";
export const PROOF_BUCKET = "agreement-proofs";

export function agreementFilePrefix(workspace: string, document: string) {
  return `${workspace}/${document}`;
}

export function libraryFilePaths(workspace: string, version: string, extension: "pdf" | "doc" | "docx") {
  const prefix = `${workspace}/library/${version}`;
  return { frozen: `${prefix}/frozen.pdf`, original: `${prefix}/original.${extension}` };
}

export function agreementFileCopies(workspace: string, version: string, document: string, extension: "pdf" | "doc" | "docx") {
  const source = libraryFilePaths(workspace, version, extension);
  const target = agreementFilePrefix(workspace, document);
  return [
    { source: source.frozen, target: `${target}/frozen.pdf` },
    { source: source.original, target: `${target}/original.${extension}` },
  ];
}
