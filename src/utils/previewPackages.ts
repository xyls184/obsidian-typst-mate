export interface PreviewPackageSpec {
  namespace: 'preview';
  name: string;
  version: string;
}

const PREVIEW_PACKAGE_RE = /@preview\/([a-zA-Z0-9_-]+):(\d+\.\d+\.\d+)/g;

/** Extracts unique `@preview/<name>:<version>` package specs from Typst source. */
export function extractPreviewPackages(code: string): PreviewPackageSpec[] {
  const seen = new Set<string>();
  const specs: PreviewPackageSpec[] = [];
  PREVIEW_PACKAGE_RE.lastIndex = 0;

  for (let match = PREVIEW_PACKAGE_RE.exec(code); match !== null; match = PREVIEW_PACKAGE_RE.exec(code)) {
    const name = match[1];
    const version = match[2];
    if (!name || !version) continue;

    const key = `${name}:${version}`;
    if (seen.has(key)) continue;
    seen.add(key);

    specs.push({ namespace: 'preview', name, version });
  }

  return specs;
}
