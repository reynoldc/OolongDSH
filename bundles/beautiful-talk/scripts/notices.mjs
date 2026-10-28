import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const specs = [
  ['beautiful-mermaid', manifest.devDependencies['beautiful-mermaid'], 'LICENSE', 'runtime'],
  ['dompurify', manifest.devDependencies.dompurify, 'LICENSE', 'runtime; Apache-2.0 option selected'],
  ['markdown-it', manifest.devDependencies['markdown-it'], 'LICENSE', 'runtime'],
  ['elkjs', '0.11.1', 'LICENSE.md', 'runtime dependency of beautiful-mermaid; EPL-2.0'],
  ['entities', '7.0.1', 'LICENSE', 'runtime dependency of beautiful-mermaid'],
  ['entities', '4.5.0', 'LICENSE', 'runtime dependency of markdown-it'],
  ['linkify-it', '5.0.2', 'LICENSE', 'runtime dependency of markdown-it'],
  ['mdurl', '2.1.0', 'LICENSE', 'runtime dependency of markdown-it'],
  ['punycode.js', '2.3.1', 'LICENSE-MIT.txt', 'runtime dependency of markdown-it'],
  ['uc.micro', '2.1.0', 'LICENSE.txt', 'runtime dependency of markdown-it/linkify-it'],
  ['argparse', '2.0.1', 'LICENSE', 'installed CLI dependency of markdown-it; not expected in the browser bundle'],
  ['esbuild', manifest.devDependencies.esbuild, 'LICENSE.md', 'build tool; not a browser runtime dependency'],
  ['@types/trusted-types', '2.0.7', 'LICENSE', 'optional DOMPurify type declarations; not browser runtime code'],
];

let text = `THIRD-PARTY-NOTICES\n===================\n\nThe original @local/dsh-beautiful-talk implementation and icon are licensed\nunder MIT (copyright 2026 local); that grant does not relicense dependencies.\nReference plugins were consulted for functionality only. No code or artwork\nwas copied from the reference beautiful-talk plugin, whose visible license\nwas not available. Dependency code below is included under its own license.\n\nThese notices reproduce actual license files from the workspace pnpm install.\nSources are relative to this package. Versions are locked by pnpm-lock.yaml.\nThe build preserves legal comments and mechanically bundles library code;\nupstream library source files are not manually modified.\n\nDOMPurify is used under its Apache-2.0 alternative. Its complete original\nApache license file is retained below without implying that it is MIT.\nDOMPurify attribution from the installed src/license_header:\n(c) Cure53 and other contributors.\n\nELK/elkjs source availability (EPL-2.0):\nThe elkjs 0.11.1 component is available as source under EPL-2.0 from:\nhttps://github.com/kieler/elkjs/tree/v0.11.1\nhttps://github.com/kieler/elkjs\nPublished component: https://registry.npmjs.org/elkjs/-/elkjs-0.11.1.tgz\nUnderlying Eclipse Layout Kernel source: https://github.com/eclipse/elk\nThe component's license is reproduced below. These upstream contributors\nprovide no warranty and accept no liability as described in that license.\nRedistributions must preserve EPL-2.0 source availability and notices.\n\nReact is provided by the Harness and remains external; no React copy is\ninstalled as a runtime dependency or distributed by this package.\n\n`;

for (const [name, version, licenseFile, role] of specs) {
  const folder = path.join('node_modules', '.pnpm', `${name.replaceAll('/', '+')}@${version}`, 'node_modules', name);
  const packagePath = path.join(root, folder, 'package.json');
  const licensePath = path.join(root, folder, licenseFile);
  if (!existsSync(packagePath) || !existsSync(licensePath)) {
    throw new Error(`Missing actual package/license for ${name}@${version}; update the notices dependency table.`);
  }
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8'));
  if (pkg.version !== version) throw new Error(`Unexpected installed version for ${name}.`);
  const repository = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  text += `-------------------------------------------------------------------------------\n${name}@${version}\nRole: ${role}\nDeclared license: ${pkg.license ?? 'see actual license below'}\nLicense source: ${path.join(folder, licenseFile).replaceAll('\\', '/')}\nRepository: ${repository ?? pkg.homepage ?? 'not declared in installed package'}\nPublished package: https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${version}.tgz\n\n${readFileSync(licensePath, 'utf8').trimEnd()}\n\n`;
}

// The installed esbuild native executable has no separate license file; the
// package manifest declares MIT, covered by the esbuild license above.
text += `-------------------------------------------------------------------------------\n@esbuild/win32-x64@${manifest.devDependencies.esbuild}\nRole: build-time platform executable only; not redistributed in lib/client.js.\nLicense: MIT, covered by the esbuild LICENSE.md reproduced above.\nSource: installed platform package.json and esbuild/LICENSE.md.\n\n`;
writeFileSync(path.join(root, 'THIRD-PARTY-NOTICES'), text, 'utf8');
console.log(`Recorded ${specs.length} actual dependency license files in THIRD-PARTY-NOTICES.`);
