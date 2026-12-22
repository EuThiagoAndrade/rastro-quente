// Invariantes de segurança do repositório: .env*, hook pre-commit e configuração do gitleaks (ADR-012).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOKS_DIR = path.join(RAIZ, '.githooks');
const limpar = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

// Montado em partes para o próprio teste não ser barrado pelo hook nem pelo gitleaks.
const TOKEN_FICTICIO = `pst${'_a8Kd93LmQz71XvBn04TyRw65'}::${'Zx81PqLm37VbNc92KdJf46Hs'}`;

const COM_TOKEN = [
  `PROTON_PASS_PERSONAL_ACCESS_TOKEN=${TOKEN_FICTICIO}`,
  `token: "${TOKEN_FICTICIO}"`,
  `pass-cli login --pat ${TOKEN_FICTICIO}`,
  TOKEN_FICTICIO,
];

const SEM_TOKEN = [
  'formato: pst_<token>::<key>',
  'PROTON_PASS_PERSONAL_ACCESS_TOKEN=pst_xxxx...xxxx::TOKENKEY',
  'RQ_GEMINI_CHAVE="pass://11 - Dev/rastro-quente/RQ_GEMINI_CHAVE"',
];

function utf16le(texto) {
  return Buffer.from(texto, 'utf16le');
}

function utf16be(texto) {
  const buf = Buffer.from(texto, 'utf16le');
  buf.swap16();
  return buf;
}

function ambienteLimpo(gitconfigPath) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GIT_')) env[k] = v;
  }
  env.GIT_CONFIG_GLOBAL = gitconfigPath;
  env.GIT_CONFIG_NOSYSTEM = '1';
  return env;
}

function gitSync(args, { cwd, env }) {
  try {
    const stdout = execFileSync(
      'git',
      ['-c', 'user.name=teste', '-c', 'user.email=teste@example.com', ...args],
      { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return { status: 0, stdout, stderr: '' };
  } catch (e) {
    return {
      status: e.status ?? 1,
      stdout: String(e.stdout ?? ''),
      stderr: String(e.stderr ?? ''),
    };
  }
}

async function commitarComHook(conteudo, { hooks = HOOKS_DIR, antes = null } = {}) {
  const base = await mkdtemp(path.join(tmpdir(), 'rq-hook-'));
  try {
    const gitconfig = path.join(base, 'gitconfig');
    await writeFile(gitconfig, '', 'utf8');
    const env = ambienteLimpo(gitconfig);
    const repo = path.join(base, 'repo');
    await mkdir(repo, { recursive: true });

    const arquivos = typeof conteudo === 'string'
      ? { 'nota.txt': Buffer.from(`${conteudo}\n`, 'utf8') }
      : conteudo;

    for (const [nome, dados] of Object.entries(arquivos)) {
      const destino = path.join(repo, nome);
      await mkdir(path.dirname(destino), { recursive: true });
      await writeFile(destino, dados);
    }

    const rodar = (...args) => gitSync(args, { cwd: repo, env });
    assert.equal(rodar('init', '-q').status, 0);
    if (antes) await antes(rodar, repo);
    assert.equal(rodar('add', '-f', '.').status, 0);
    const hooksPosix = hooks.replaceAll('\\', '/');
    return rodar('-c', `core.hooksPath=${hooksPosix}`, 'commit', '-m', 'teste');
  } finally {
    await limpar(base);
  }
}

test('nenhum arquivo .env* (exceto .env.example) está versionado no Git', () => {
  const saida = execFileSync('git', ['ls-files', '-z'], { cwd: RAIZ, encoding: 'utf8' });
  const proibidos = saida
    .split('\0')
    .filter(Boolean)
    .filter((p) => {
      const nome = path.posix.basename(p);
      return nome.startsWith('.env') && nome !== '.env.example';
    });
  assert.deepEqual(proibidos, []);
});

test('.gitignore e .vercelignore protegem arquivos .env*', async () => {
  for (const arquivo of ['.gitignore', '.vercelignore']) {
    const linhas = new Set((await readFile(path.join(RAIZ, arquivo), 'utf8')).split(/\r?\n/).map((l) => l.trim()));
    assert.ok(linhas.has('.env'), `${arquivo} deve ignorar .env`);
    assert.ok(linhas.has('.env.*'), `${arquivo} deve ignorar .env.*`);
  }
});

test('hook bloqueia .env e .env.pass, mas aceita .env.example', async () => {
  for (const nome of ['.env', '.env.pass', '.env.local']) {
    const r = await commitarComHook({ [nome]: Buffer.from('A=1\n', 'utf8') });
    assert.notEqual(r.status, 0, `${nome} deveria ser bloqueado`);
    assert.match(`${r.stdout}\n${r.stderr}`, /arquivo de ambiente/);
  }
  const ok = await commitarComHook({ '.env.example': Buffer.from('A=\n', 'utf8') });
  assert.equal(ok.status, 0, `${ok.stdout}\n${ok.stderr}`);
});

test('hook bloqueia token do Proton Pass (pst_...) sem vazar o token na saída', async () => {
  for (const conteudo of COM_TOKEN) {
    const r = await commitarComHook(conteudo);
    const saida = `${r.stdout}\n${r.stderr}`;
    assert.notEqual(r.status, 0);
    assert.match(saida, /possível segredo/);
    assert.ok(!saida.includes(TOKEN_FICTICIO), 'token não pode aparecer na saída do hook');
  }
});

test('hook bloqueia token no início de um diff grande (regressão de grep -q com pipefail)', async () => {
  const resto = Array.from({ length: 20_000 }, (_, n) => `linha comum ${n} com algum texto`).join('\n');
  const r = await commitarComHook(`${TOKEN_FICTICIO}\n${resto}`);
  assert.notEqual(r.status, 0);
  assert.match(`${r.stdout}\n${r.stderr}`, /possível segredo/);
});

test('hook bloqueia se o git diff falhar', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'rq-hook-falha-'));
  try {
    const hooks = path.join(base, 'hooks');
    await mkdir(hooks, { recursive: true });
    const hookReal = path.join(HOOKS_DIR, 'pre-commit').replaceAll('\\', '/');
    const wrapper = path.join(hooks, 'pre-commit');
    await writeFile(
      wrapper,
      [
        '#!/usr/bin/env bash',
        'git() { [[ "$*" == *" -U0 "* ]] && return 128; command git "$@"; }',
        'export -f git',
        `exec bash "${hookReal}"`,
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(wrapper, 0o755);
    const r = await commitarComHook('texto comum', { hooks });
    assert.notEqual(r.status, 0);
    assert.match(`${r.stdout}\n${r.stderr}`, /a busca por segredos falhou/);
  } finally {
    await limpar(base);
  }
});

test('hook bloqueia segredo em texto UTF-16 do Windows (com e sem BOM, LE e BE, e misto)', async () => {
  const texto = `anotação\r\n${TOKEN_FICTICIO}\r\nfim\r\n`;
  const cenarios = {
    'utf-16-le com BOM': Buffer.concat([Buffer.from([0xff, 0xfe]), utf16le(texto)]),
    'utf-16-be com BOM': Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be(texto)]),
    'utf-16-le sem BOM': utf16le(texto),
    'utf-16-be sem BOM': utf16be(texto),
    'utf-16-le no fim de arquivo UTF-8': Buffer.concat([Buffer.from('linha comum\n'.repeat(1000), 'utf8'), utf16le(texto)]),
  };
  for (const [nome, dados] of Object.entries(cenarios)) {
    const r = await commitarComHook({ 'nota.txt': dados });
    const saida = `${r.stdout}\n${r.stderr}`;
    assert.notEqual(r.status, 0, `${nome} deveria ser bloqueado`);
    assert.match(saida, /possível segredo/, nome);
    assert.ok(!saida.includes(TOKEN_FICTICIO), `token vazou em ${nome}`);
  }
});

test('hook ignora textconv configurado no repositório', async () => {
  const r = await commitarComHook(
    {
      '.gitattributes': Buffer.from('*.dat diff=resumo\n', 'utf8'),
      'nota.dat': Buffer.concat([Buffer.from([0xff, 0xfe]), utf16le(TOKEN_FICTICIO)]),
    },
    {
      antes: (git) => {
        assert.equal(git('config', 'diff.resumo.textconv', 'true').status, 0);
      },
    },
  );
  assert.notEqual(r.status, 0);
  assert.match(`${r.stdout}\n${r.stderr}`, /possível segredo/);
});

test('hook examina link simbólico que vira arquivo (status T)', async () => {
  const r = await commitarComHook(
    {
      'destino.txt': Buffer.from('outro.txt', 'utf8'),
      'nota.txt': Buffer.concat([Buffer.from([0xff, 0xfe]), utf16le(TOKEN_FICTICIO)]),
    },
    {
      antes: (git) => {
        const hash = git('hash-object', '-w', 'destino.txt');
        assert.equal(hash.status, 0);
        assert.equal(git('update-index', '--add', '--cacheinfo', `120000,${hash.stdout.trim()},nota.txt`).status, 0);
        assert.equal(git('commit', '-m', 'link').status, 0);
        assert.equal(git('config', 'core.symlinks', 'true').status, 0);
      },
    },
  );
  assert.notEqual(r.status, 0);
  assert.match(`${r.stdout}\n${r.stderr}`, /possível segredo/);
});

test('hook aceita exemplos e referências pass://... em UTF-8 e UTF-16', async () => {
  for (const conteudo of SEM_TOKEN) {
    const r = await commitarComHook(conteudo);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  }
  const utf16Seguro = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    utf16le(['anotação', ...SEM_TOKEN].join('\r\n')),
  ]);
  const rUtf16 = await commitarComHook({ 'nota.txt': utf16Seguro });
  assert.equal(rUtf16.status, 0, `${rUtf16.stdout}\n${rUtf16.stderr}`);
});

test('.gitleaks.toml estende o padrão e compartilha a mesma regex do pre-commit', async () => {
  const toml = await readFile(path.join(RAIZ, '.gitleaks.toml'), 'utf8');
  assert.match(toml, /^\s*useDefault\s*=\s*true\s*$/m);
  assert.match(toml, /^\s*id\s*=\s*"proton-pass-token"\s*$/m);
  const m = toml.match(/^\s*regex\s*=\s*'''([^']+)'''\s*$/m);
  assert.ok(m, '.gitleaks.toml deve definir regex da regra proton-pass-token');
  const padrao = m[1];
  const hook = await readFile(path.join(HOOKS_DIR, 'pre-commit'), 'utf8');
  assert.ok(hook.includes(padrao), 'pre-commit deve conter exatamente a mesma regex do .gitleaks.toml');
  const re = new RegExp(padrao);
  for (const texto of COM_TOKEN) assert.ok(re.test(texto), `regex deveria casar: ${texto}`);
  for (const texto of SEM_TOKEN) assert.ok(!re.test(texto), `regex não deveria casar: ${texto}`);
});
