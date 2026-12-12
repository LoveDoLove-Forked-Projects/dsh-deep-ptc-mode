// Build lib/client.js from src/client.
//
// src/client/index.js is the plugin factory. Each `// @client <name>` marker line in it is followed by
// src/client/<name>.js, with its `export` keywords dropped and indented to the marker; lines that start
// inside a multi-line template literal (the stylesheets) keep their text exactly. index.js itself
// wires the modules: every module is a factory that receives what it uses as parameters.
//
// --check fails when lib/client.js is stale, and when a module uses a name declared in the factory's
// closure without receiving it: such a dependency works only by accident of where the text is pasted.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8').replaceAll('\r\n', '\n');

/** For each line, whether it starts inside a template literal (rough lexer: strings, comments, `${}`). */
export function templateLines(source) {
  const inside = [false];
  const stack = ['code'];
  const depth = [0];
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    const top = stack.at(-1);
    if (c === '\n') { inside.push(stack.includes('template')); continue; }
    if (top === 'template') {
      if (c === '\\') { i++; continue; }
      if (c === '`') { stack.pop(); continue; }
      if (c === '$' && source[i + 1] === '{') { stack.push('code'); depth.push(0); i++; }
      continue;
    }
    if (c === '/' && source[i + 1] === '/') { while (i + 1 < source.length && source[i + 1] !== '\n') i++; continue; }
    if (c === '/' && source[i + 1] === '*') { const end = source.indexOf('*/', i + 2); for (let k = i; k < end; k++) if (source[k] === '\n') inside.push(false); i = end + 1; continue; }
    if (c === "'" || c === '"') { const quote = c; i++; while (i < source.length && source[i] !== quote && source[i] !== '\n') { if (source[i] === '\\') i++; i++; } continue; }
    if (c === '`') { stack.push('template'); continue; }
    if (c === '{') depth[depth.length - 1]++;
    else if (c === '}') {
      if (depth.at(-1) === 0 && stack.length > 1) { stack.pop(); depth.pop(); } else depth[depth.length - 1]--;
    }
  }
  return inside;
}

/** The source with comments, quoted strings and template text blanked; `${}` expressions stay. */
export function codeOnly(source) {
  const out = source.split('');
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' '; };
  const stack = ['code'];
  const depth = [0];
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (stack.at(-1) === 'template') {
      if (c === '\\') { blank(i, i + 2); i++; continue; }
      if (c === '`') { stack.pop(); continue; }
      if (c === '$' && source[i + 1] === '{') { stack.push('code'); depth.push(0); i++; continue; }
      blank(i, i + 1);
      continue;
    }
    if (c === '/' && source[i + 1] === '/') { const end = source.indexOf('\n', i); blank(i, end < 0 ? source.length : end); i = (end < 0 ? source.length : end) - 1; continue; }
    if (c === '/' && source[i + 1] === '*') { const end = source.indexOf('*/', i + 2) + 2; blank(i, end); i = end - 1; continue; }
    if (c === "'" || c === '"') { let k = i + 1; while (k < source.length && source[k] !== c && source[k] !== '\n') { if (source[k] === '\\') k++; k++; } blank(i + 1, k); i = k; continue; }
    if (c === '`') { stack.push('template'); continue; }
    if (c === '{') depth[depth.length - 1]++;
    else if (c === '}') {
      if (depth.at(-1) === 0 && stack.length > 1) { stack.pop(); depth.pop(); } else depth[depth.length - 1]--;
    }
  }
  return out.join('');
}

export function indent(source, prefix) {
  const inside = templateLines(source);
  return source.split('\n').map((line, index) => (line === '' || inside[index] ? line : prefix + line)).join('\n');
}

/** Names declared at the top of the factory (two-space indent), including destructured wiring results. */
export function closureNames(index) {
  const names = new Set([...index.matchAll(/^ {2}(?:async )?(?:function\*?|const|let|class) ([\w$]+)/gmu)].map(m => m[1]));
  for (const [, list] of index.matchAll(/^ {2}const \{([^}]*)\} = /gmu)) for (const part of list.split(',')) { const name = part.trim().split(/\s*:\s*/u).at(-1); if (name) names.add(name); }
  return names;
}

/** Closure names a module uses without declaring or receiving them. */
export function hiddenDependencies(module, closure) {
  const received = new Set([...module.matchAll(/^export function \w+\(\{([^}]*)\}/gmu)]
    .flatMap(([, list]) => list.split(',').map(part => part.trim().split(/\s*[:=]\s*/u)[0]).filter(Boolean)));
  const own = new Set([...module.matchAll(/(?:function\*?|const|let|var|class) ([\w$]+)/gmu)].map(m => m[1]));
  for (const [, list] of module.matchAll(/(?:const|let) \{([^}]*)\} = /gmu)) for (const part of list.split(',')) { const name = part.trim().split(/\s*[:=]\s*/u).at(-1); if (name) own.add(name); }
  const code = codeOnly(module);
  return [...closure].filter(name => !received.has(name) && !own.has(name)
    && new RegExp(`(?:(?<![\\w$.])|(?<=\\.\\.\\.))${name.replace(/[$]/gu, '\\$')}(?![\\w$])(?!\\s*:(?!:))`, 'u').test(code));
}

export function build() {
  const index = read('src/client/index.js');
  const problems = [];
  const closure = closureNames(index);
  const used = new Set();
  // Pure modules are bundled from the very same file the host imports.
  const shared = index.replace(/^( *)\/\/ @shared ([\w-]+\/[\w-]+)\n/gmu, (_marker, prefix, path) => {
    const module = read(`lib/${path}.mjs`);
    if (/^import /mu.test(module)) problems.push(`Shared module ${path} must be standalone`);
    return indent(module.replace(/^export /gmu, '').trimEnd(), prefix) + '\n';
  });
  const source = shared.replace(/^( *)\/\/ @client ([\w-]+)\n/gmu, (_marker, prefix, name) => {
    used.add(name);
    // Direct module tests use ESM imports. The bundle already includes each factory
    // at its marker, so omit only imports with an earlier, matching declaration.
    const module = read(`src/client/${name}.js`).replace(
      /^import \{ (\w+) \} from '\.\/([\w-]+)\.js';\n/gmu,
      (_, factory, file) => {
        if (!used.has(file) || file === name || !read(`src/client/${file}.js`).includes(`export function ${factory}(`)) {
          problems.push(`${name}: missing preceding factory ${factory} in ${file}`);
        }
        return '';
      });

    const hidden = hiddenDependencies(module, closure);
    if (hidden.length) problems.push(`src/client/${name}.js uses ${hidden.join(', ')} from index.js without receiving it`);
    return indent(module.replace(/^export /gmu, '').trimEnd(), prefix) + '\n';
  });
  for (const file of readdirSync(new URL('src/client/', root))) {
    const name = file.replace(/\.js$/u, '');
    if (file.endsWith('.js') && name !== 'index' && !used.has(name)) problems.push(`src/client/${file} has no // @client ${name} marker in index.js`);
  }
  return { bundle: '// Generated by npm run build:client from src/client.\n' + source, problems };
}

if (process.argv[1]?.endsWith('build-client.mjs')) {
  const { bundle, problems } = build();
  if (process.argv.includes('--check')) {
    if (read('lib/client.js') !== bundle) throw new Error('Client bundle is stale. Run npm run build:client.');
    if (problems.length) throw new Error(problems.join('\n'));
  } else {
    writeFileSync(new URL('lib/client.js', root), bundle);
    for (const line of problems) console.warn(line);
  }
}
