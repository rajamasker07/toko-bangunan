import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getAppVersionInfo } from '../utils/version.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../../../..');

function readJson(relPath: string): any {
  return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8'));
}

function runTests() {
  console.log('🧪 Memulai pengujian konsistensi & mekanisme App Versioning...\n');

  const versionFile = readJson('version.json');
  const rootPkg = readJson('package.json');
  const backendPkg = readJson('apps/api/package.json');
  const frontendPkg = readJson('apps/admin-web/package.json');
  const mobilePkg = readJson('apps/gudang-mobile/package.json');
  const kasirMobilePkg = readJson('apps/kasir-mobile/package.json');
  const sharedPkg = readJson('packages/shared/package.json');

  const semverRegex = /^\d+\.\d+\.\d+$/;
  if (!semverRegex.test(versionFile.version)) {
    throw new Error(`version.json memiliki format tidak valid: ${versionFile.version}`);
  }

  console.log(`1. Cek sinkronisasi SemVer lintas workspace (${versionFile.version})...`);
  if (
    rootPkg.version !== versionFile.version ||
    backendPkg.version !== versionFile.version ||
    frontendPkg.version !== versionFile.version ||
    mobilePkg.version !== versionFile.version ||
    kasirMobilePkg.version !== versionFile.version ||
    sharedPkg.version !== versionFile.version
  ) {
    throw new Error(
      `Versi tidak sinkron! version.json=${versionFile.version}, root=${rootPkg.version}, api=${backendPkg.version}, admin-web=${frontendPkg.version}, gudang-mobile=${mobilePkg.version}, kasir-mobile=${kasirMobilePkg.version}, shared=${sharedPkg.version}`
    );
  }
  console.log('   ✓ Seluruh file manifest sinkron.');

  console.log('2. Cek output runtime getAppVersionInfo()...');
  const runtimeInfo = getAppVersionInfo();
  console.log(
    `   ✓ Runtime info: v${runtimeInfo.version} (${runtimeInfo.commit}) | API ${runtimeInfo.apiVersion} | Env: ${runtimeInfo.environment}`
  );
  if (runtimeInfo.version !== versionFile.version) {
    throw new Error(`getAppVersionInfo().version (${runtimeInfo.version}) != ${versionFile.version}`);
  }
  if (runtimeInfo.apiVersion !== (versionFile.apiVersion || 'v1')) {
    throw new Error(`apiVersion tidak sesuai: ${runtimeInfo.apiVersion}`);
  }
  if (!runtimeInfo.commit) {
    throw new Error('Commit hash kosong');
  }

  console.log('3. Cek simulasi skrip rilis (node scripts/release.mjs patch --dry-run)...');
  const dryOutput = execSync('node scripts/release.mjs patch --dry-run', {
    cwd: ROOT_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).toString();

  const [maj, min, pat] = versionFile.version.split('.').map(Number);
  const expectedNextPatch = `${maj}.${min}.${pat + 1}`;
  if (!dryOutput.includes(`v${expectedNextPatch}`)) {
    throw new Error(
      `Output dry-run tidak menampilkan target versi v${expectedNextPatch}:\n${dryOutput}`
    );
  }

  // Pastikan dry-run tidak memodifikasi version.json
  const afterDryRun = readJson('version.json');
  if (afterDryRun.version !== versionFile.version) {
    throw new Error('Mode --dry-run tidak boleh memodifikasi version.json!');
  }
  const dryForceOutput = execSync(
    'node scripts/release.mjs patch --force-update --min-version=1.3.0 --dry-run',
    {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  ).toString();
  if (
    !dryForceOutput.includes('<!-- app-update:') ||
    !dryForceOutput.includes('"forceUpdate":true') ||
    !dryForceOutput.includes('"minSupportedVersion":"1.3.0"')
  ) {
    throw new Error(
      `Output dry-run --force-update tidak menyertakan direktif app-update:\n${dryForceOutput}`
    );
  }
  console.log(`   ✓ Simulasi rilis patch -> v${expectedNextPatch} & direktif Force Update valid.`);

  console.log('4. Cek konsistensi branding "Sahabat Admin" & bebas badge versi hardcoded di UI Frontend...');
  const uiFilesToCheck = [
    'apps/admin-web/src/components/Navbar.tsx',
    'apps/admin-web/src/components/LoginView.tsx',
    'apps/admin-web/src/components/Sidebar.tsx',
    'apps/admin-web/index.html',
  ];
  for (const rel of uiFilesToCheck) {
    const content = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    if (/v1\.0\s*Pro/i.test(content)) {
      throw new Error(`Ditemukan badge versi hardcoded "v1.0 Pro" di ${rel}!`);
    }
    if (/BangunJaya POS/i.test(content)) {
      throw new Error(`Ditemukan nama lama "BangunJaya POS" di ${rel}!`);
    }
  }
  for (const rel of [
    'apps/admin-web/src/components/Navbar.tsx',
    'apps/admin-web/src/components/LoginView.tsx',
  ]) {
    const content = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    if (!content.includes('CLIENT_VERSION_INFO') || !content.includes('APP_BRAND')) {
      throw new Error(`${rel} wajib menggunakan CLIENT_VERSION_INFO dan APP_BRAND!`);
    }
  }
  console.log('   ✓ Seluruh komponen UI menggunakan APP_BRAND ("Sahabat Admin") & CLIENT_VERSION_INFO dinamis.');

  console.log('\n✅ Semua pengujian App Versioning LULUS!');
}

runTests();
