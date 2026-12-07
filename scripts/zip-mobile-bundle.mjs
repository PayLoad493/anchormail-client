// PowerShell's Compress-Archive stores backslash path separators on Windows,
// which Android's unzip (and most non-Windows tools) treat as a literal
// filename character rather than a directory separator. That silently
// corrupts the CapacitorUpdater bundle structure (assets end up as flat
// files named "assets\\foo.js" instead of inside an assets/ folder), which
// is why live updates failed to apply. archiver always writes forward
// slashes, matching the ZIP spec.
import archiver from 'archiver';
import fs from 'fs';

const [, , distDir, outFile] = process.argv;
if (!distDir || !outFile) {
  console.error('Usage: node zip-mobile-bundle.mjs <distDir> <outFile>');
  process.exit(1);
}

const output = fs.createWriteStream(outFile);
const archive = archiver('zip', { zlib: { level: 9 } });

output.on('close', () => {
  console.log(`Wrote ${outFile}: ${archive.pointer()} bytes`);
});
archive.on('error', (err) => { throw err; });
archive.pipe(output);
archive.directory(distDir, false);
archive.finalize();
