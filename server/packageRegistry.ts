export type PackageEcosystem = 'npm' | 'pypi' | 'maven';

export interface PackageRegistryEntry {
  ecosystem: PackageEcosystem;
  name: string;
  version: string;
  description: string;
  installHint: string;
  homepage?: string;
}

export interface PackageSearchResult {
  ecosystem: PackageEcosystem;
  query: string;
  source: 'live-registry' | 'curated-fallback';
  packages: PackageRegistryEntry[];
  warning?: string;
}

const CURATED_FALLBACKS: Record<PackageEcosystem, PackageRegistryEntry[]> = {
  npm: [
    {
      ecosystem: 'npm',
      name: 'electron',
      version: '^33.2.0',
      description: 'Build cross platform desktop apps with JavaScript, HTML, and CSS',
      installHint: 'npm install --save-dev electron',
    },
    {
      ecosystem: 'npm',
      name: 'electron-builder',
      version: '^25.1.8',
      description: 'Complete solution to package and build Electron apps for Windows (.exe), macOS (.dmg), and Linux (.AppImage)',
      installHint: 'npm install --save-dev electron-builder',
    },
    {
      ecosystem: 'npm',
      name: '@google/genai',
      version: '^1.4.0',
      description: 'Official Google Gen AI TypeScript SDK for Gemini models',
      installHint: 'npm install @google/genai',
    },
    {
      ecosystem: 'npm',
      name: 'express',
      version: '^4.21.2',
      description: 'Fast, unopinionated, minimalist web framework for Node.js',
      installHint: 'npm install express',
    },
  ],
  pypi: [
    {
      ecosystem: 'pypi',
      name: 'PySide6',
      version: '6.8.1',
      description: 'Official Python bindings for Qt6 GUI desktop applications',
      installHint: 'pip install PySide6',
    },
    {
      ecosystem: 'pypi',
      name: 'customtkinter',
      version: '5.2.2',
      description: 'Modern and customizable Python UI library based on Tkinter',
      installHint: 'pip install customtkinter',
    },
    {
      ecosystem: 'pypi',
      name: 'pywebview',
      version: '5.3.2',
      description: 'Build lightweight native GUI desktop wrappers around HTML/JS web apps',
      installHint: 'pip install pywebview',
    },
    {
      ecosystem: 'pypi',
      name: 'pyinstaller',
      version: '6.11.1',
      description: 'Bundles Python applications and dependencies into standalone .exe / .app / AppImage executables',
      installHint: 'pip install pyinstaller',
    },
    {
      ecosystem: 'pypi',
      name: 'google-genai',
      version: '1.5.0',
      description: 'Official Google Gen AI Python SDK',
      installHint: 'pip install google-genai',
    },
  ],
  maven: [
    {
      ecosystem: 'maven',
      name: 'androidx.compose.material3:material3',
      version: '1.3.1',
      description: 'Jetpack Compose Material Design 3 UI components for Android',
      installHint: 'implementation("androidx.compose.material3:material3:1.3.1")',
    },
    {
      ecosystem: 'maven',
      name: 'androidx.activity:activity-compose',
      version: '1.9.3',
      description: 'Compose integration with Android Activity',
      installHint: 'implementation("androidx.activity:activity-compose:1.9.3")',
    },
    {
      ecosystem: 'maven',
      name: 'androidx.navigation:navigation-compose',
      version: '2.8.5',
      description: 'Jetpack Navigation integration for Compose',
      installHint: 'implementation("androidx.navigation:navigation-compose:2.8.5")',
    },
    {
      ecosystem: 'maven',
      name: 'org.robolectric:robolectric',
      version: '4.14.1',
      description: 'Android unit testing framework running fast in local JVM',
      installHint: 'testImplementation("org.robolectric:robolectric:4.14.1")',
    },
  ],
};

function sanitizeQuery(raw: string): string {
  return raw.trim().replace(/[^\w.@:/+\-\s]/g, ' ').replace(/\s+/g, ' ').slice(0, 120);
}

export async function searchPackageRegistry(
  ecosystemInput: string,
  queryInput: string
): Promise<PackageSearchResult> {
  const ecoLower = (ecosystemInput || 'npm').trim().toLowerCase();
  const ecosystem: PackageEcosystem =
    ecoLower === 'pypi' || ecoLower === 'python' || ecoLower === 'pip'
      ? 'pypi'
      : ecoLower === 'maven' || ecoLower === 'gradle' || ecoLower === 'android' || ecoLower === 'kotlin'
        ? 'maven'
        : 'npm';

  const query = sanitizeQuery(queryInput);
  if (!query) {
    return {
      ecosystem,
      query,
      source: 'curated-fallback',
      packages: CURATED_FALLBACKS[ecosystem],
    };
  }

  try {
    if (ecosystem === 'npm') {
      const url = `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(query)}&size=6`;
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Hafiz-Code-Editor' },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          objects?: Array<{
            package?: {
              name?: string;
              version?: string;
              description?: string;
              links?: { homepage?: string; npm?: string };
            };
          }>;
        };
        const packages: PackageRegistryEntry[] = (data.objects ?? [])
          .filter((o) => o.package?.name)
          .map((o) => ({
            ecosystem: 'npm' as const,
            name: o.package!.name!,
            version: o.package!.version || 'latest',
            description: o.package!.description || '',
            installHint: `npm install ${o.package!.name!}`,
            homepage: o.package!.links?.homepage || o.package!.links?.npm,
          }));
        if (packages.length > 0) {
          return { ecosystem, query, source: 'live-registry', packages };
        }
      }
    } else if (ecosystem === 'pypi') {
      const pkgSlug = query.split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9._-]/g, '');
      if (pkgSlug) {
        const url = `https://pypi.org/pypi/${encodeURIComponent(pkgSlug)}/json`;
        const res = await fetch(url, {
          headers: { Accept: 'application/json', 'User-Agent': 'Hafiz-Code-Editor' },
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            info?: {
              name?: string;
              version?: string;
              summary?: string;
              home_page?: string;
              project_url?: string;
            };
          };
          if (data.info?.name) {
            return {
              ecosystem,
              query,
              source: 'live-registry',
              packages: [
                {
                  ecosystem: 'pypi',
                  name: data.info.name,
                  version: data.info.version || 'latest',
                  description: data.info.summary || '',
                  installHint: `pip install ${data.info.name}==${data.info.version || ''}`.replace(/==$/, ''),
                  homepage: data.info.home_page || data.info.project_url,
                },
              ],
            };
          }
        }
      }
    } else if (ecosystem === 'maven') {
      const url = `https://search.maven.org/solrsearch/select?q=${encodeURIComponent(query)}&rows=6&wt=json`;
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Hafiz-Code-Editor' },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          response?: {
            docs?: Array<{
              id?: string;
              g?: string;
              a?: string;
              latestVersion?: string;
            }>;
          };
        };
        const packages: PackageRegistryEntry[] = (data.response?.docs ?? [])
          .filter((d) => d.g && d.a)
          .map((d) => {
            const coord = `${d.g}:${d.a}`;
            const ver = d.latestVersion || '1.0.0';
            return {
              ecosystem: 'maven' as const,
              name: coord,
              version: ver,
              description: `Maven Central artifact ${coord}`,
              installHint: `implementation("${coord}:${ver}")`,
              homepage: `https://central.sonatype.com/artifact/${d.g}/${d.a}/${ver}`,
            };
          });
        if (packages.length > 0) {
          return { ecosystem, query, source: 'live-registry', packages };
        }
      }
    }
  } catch {
    // fallback below
  }

  const lowerQ = query.toLowerCase();
  const matched = CURATED_FALLBACKS[ecosystem].filter(
    (p) =>
      p.name.toLowerCase().includes(lowerQ) ||
      p.description.toLowerCase().includes(lowerQ)
  );
  return {
    ecosystem,
    query,
    source: 'curated-fallback',
    packages: matched.length > 0 ? matched : CURATED_FALLBACKS[ecosystem],
    warning: 'Live registry search unavailable or returned no exact match; showing verified compatible package versions.',
  };
}
