const fs = require('fs');
const path = require('path');
const { minify } = require('terser');
const CleanCSS = require('clean-css');
const htmlMinifier = require('html-minifier-terser');

const SRC_DIR = path.join(__dirname, 'src');
const DIST_DIR = path.join(__dirname, 'dist');
const ICONS_DIR = path.join(__dirname, 'icons');

// Ensure dist directory exists
if (!fs.existsSync(DIST_DIR)) {
  fs.mkdirSync(DIST_DIR, { recursive: true });
}

async function minifyJS(filePath) {
  const code = fs.readFileSync(filePath, 'utf8');
  const result = await minify(code, {
    compress: {
      drop_console: true,
      drop_debugger: true,
      passes: 2
    },
    mangle: true,
    format: {
      comments: false
    }
  });
  return result.code;
}

function minifyCSS(filePath) {
  const code = fs.readFileSync(filePath, 'utf8');
  const result = new CleanCSS({
    level: 2
  }).minify(code);
  return result.styles;
}

async function minifyHTML(filePath) {
  const code = fs.readFileSync(filePath, 'utf8');
  const result = await htmlMinifier.minify(code, {
    collapseWhitespace: true,
    removeComments: true,
    removeRedundantAttributes: true,
    removeEmptyAttributes: true,
    minifyCSS: true,
    minifyJS: true
  });
  return result;
}

async function build() {
  console.log('🔧 Building Extension Stabilizer...\n');

  try {
    // Minify background.js
    console.log('  📦 Minifying background.js...');
    const backgroundJS = await minifyJS(path.join(SRC_DIR, 'background.js'));
    fs.writeFileSync(path.join(DIST_DIR, 'background.js'), backgroundJS);
    console.log('     ✅ Done');

    // Minify popup.js
    console.log('  📦 Minifying popup.js...');
    const popupJS = await minifyJS(path.join(SRC_DIR, 'popup.js'));
    fs.writeFileSync(path.join(DIST_DIR, 'popup.js'), popupJS);
    console.log('     ✅ Done');

    // Minify popup.css
    console.log('  📦 Minifying popup.css...');
    const popupCSS = minifyCSS(path.join(SRC_DIR, 'popup.css'));
    fs.writeFileSync(path.join(DIST_DIR, 'popup.css'), popupCSS);
    console.log('     ✅ Done');

    // Minify popup.html
    console.log('  📦 Minifying popup.html...');
    const popupHTML = await minifyHTML(path.join(SRC_DIR, 'popup.html'));
    fs.writeFileSync(path.join(DIST_DIR, 'popup.html'), popupHTML);
    console.log('     ✅ Done');

    // Copy and fix manifest.json paths for dist
    console.log('  📋 Copying manifest.json...');
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8'));
    // Fix paths for dist folder (files are at root, not in src/)
    if (manifest.background && manifest.background.service_worker) {
      manifest.background.service_worker = manifest.background.service_worker.replace('src/', '');
    }
    if (manifest.action && manifest.action.default_popup) {
      manifest.action.default_popup = manifest.action.default_popup.replace('src/', '');
    }
    fs.writeFileSync(
      path.join(DIST_DIR, 'manifest.json'),
      JSON.stringify(manifest, null, 2)
    );
    console.log('     ✅ Done');

    // Copy icons
    console.log('  🖼️  Copying icons...');
    const distIconsDir = path.join(DIST_DIR, 'icons');
    if (!fs.existsSync(distIconsDir)) {
      fs.mkdirSync(distIconsDir, { recursive: true });
    }
    const iconFiles = fs.readdirSync(ICONS_DIR);
    for (const icon of iconFiles) {
      fs.copyFileSync(
        path.join(ICONS_DIR, icon),
        path.join(distIconsDir, icon)
      );
    }
    console.log(`     ✅ Copied ${iconFiles.length} icons`);

    // Generate CRX
    console.log('\n📦 Generating CRX file...');
    const ChromeExtension = require('crx');
    
    // Load private key from env var (CI) or file (local)
    const keyPath = path.join(__dirname, 'key.pem');
    let keyContent = process.env.CRX_PRIVATE_KEY;
    if (keyContent) {
      console.log('  🔑 Using private key from CRX_PRIVATE_KEY environment variable');
    } else if (fs.existsSync(keyPath)) {
      keyContent = fs.readFileSync(keyPath, 'utf8');
      console.log('  🔑 Using existing private key from key.pem');
    } else {
      console.log('  🔑 Generating new private key...');
      const crypto = require('crypto');
      const { privateKey: pemPrivateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
      });
      keyContent = pemPrivateKey;
      fs.writeFileSync(keyPath, keyContent);
      console.log('     ✅ Private key saved to key.pem');
    }

    const crx = new ChromeExtension({
      privateKey: keyContent,
      codebase: 'http://localhost:8000/extension.crx',
      rootDirectory: DIST_DIR
    });

    const crxBuffer = await crx.pack();
    const crxPath = path.join(__dirname, 'extension.crx');
    fs.writeFileSync(crxPath, crxBuffer);
    console.log(`  ✅ CRX generated: ${crxPath}`);

    // Create ZIP of dist folder for unpacked installation
    console.log('\n📦 Creating unpacked ZIP...');
    const archiver = require('archiver');
    const zipPath = path.join(__dirname, 'extension-unpacked.zip');
    await new Promise((resolve, reject) => {
      const archive = archiver('zip', { zlib: { level: 9 } });
      const stream = fs.createWriteStream(zipPath);
      archive.on('error', reject);
      stream.on('close', resolve);
      archive.pipe(stream);
      archive.directory(DIST_DIR, false);
      archive.finalize();
    });
    console.log(`  ✅ ZIP created: ${zipPath}`);

    // Print summary
    const getFileSize = (p) => {
      const stats = fs.statSync(p);
      return (stats.size / 1024).toFixed(2) + ' KB';
    };

    console.log('\n📊 Build Summary:');
    console.log('  ┌─────────────────────────────────────┐');
    console.log(`  │  background.js  ${getFileSize(path.join(DIST_DIR, 'background.js')).padStart(10)}       │`);
    console.log(`  │  popup.js       ${getFileSize(path.join(DIST_DIR, 'popup.js')).padStart(10)}       │`);
    console.log(`  │  popup.css      ${getFileSize(path.join(DIST_DIR, 'popup.css')).padStart(10)}       │`);
    console.log(`  │  popup.html     ${getFileSize(path.join(DIST_DIR, 'popup.html')).padStart(10)}       │`);
    console.log(`  │  extension.crx  ${getFileSize(crxPath).padStart(10)}       │`);
    console.log(`  │  extension.zip  ${getFileSize(zipPath).padStart(10)}       │`);
    console.log('  └─────────────────────────────────────┘');
    console.log('\n🎉 Build complete!');

  } catch (error) {
    console.error('\n❌ Build failed:', error.message);
    process.exit(1);
  }
}

build();
