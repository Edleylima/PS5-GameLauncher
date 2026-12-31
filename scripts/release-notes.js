// The release notes for a version, generated from the version's own
// What's New (renderer/js/patchnotes.js) in Portuguese
// (renderer/js/locales/pt.js), so publishing never depends on anyone
// typing "what changed" by hand: the build writes dist/rust/
// release-notes.md (the workflow publishes it as the release body) and
// embeds the same text in latest.yml, which the in-app updater reads
// when a release body is empty or generic.
//
//   node scripts/release-notes.js [version]   print the notes
//
// patchnotes.js and pt.js are ES modules with no imports of their own;
// Node 22 can require() those.

const path = require('path');

const root = path.join(__dirname, '..');

/** Edley's numbering: internal 2.27.0 is "V27"; from internal 2.69.0
 * on it reads "V6.9", "V7.0", "V7.1"... (2026-12-31). */
function displayVersion(version) {
  const m = /^v?2\.(\d+)\.0$/.exec(String(version || '').trim());
  if (!m) return String(version || '');
  const n = Number(m[1]);
  return n >= 69 ? 'V' + (n / 10).toFixed(1) : 'V' + n;
}

/**
 * Markdown notes for `version` from its patchnotes entry, translated with
 * `pt` (English where a string has no translation yet). Null when the
 * version has no notes entry.
 */
function formatNotes(version, notes, pt) {
  if (!notes || !Array.isArray(notes.sections) || !notes.sections.length) return null;
  const t = (s) => (pt && pt[s]) || s;
  const lines = [`## Novidades da ${displayVersion(version)}`, ''];
  for (const section of notes.sections) {
    lines.push(`### ${t(section.title)}`, '');
    for (const [title, body] of section.items || []) {
      lines.push(`- **${t(title)}**: ${t(body)}`);
    }
    lines.push('');
  }
  return lines.join('\n').trim() + '\n';
}

/** The generated notes for `version` (default: package.json's), or null. */
function releaseNotes(version) {
  const v = version || require(path.join(root, 'package.json')).version;
  const { NOTES } = require(path.join(root, 'renderer', 'js', 'patchnotes.js'));
  const pt = require(path.join(root, 'renderer', 'js', 'locales', 'pt.js')).default;
  return formatNotes(v, NOTES[v], pt);
}

if (require.main === module) {
  const notes = releaseNotes(process.argv[2]);
  if (!notes) {
    console.error(`No patchnotes entry for ${process.argv[2] || require(path.join(root, 'package.json')).version}`);
    process.exit(1);
  }
  process.stdout.write(notes);
}

module.exports = { displayVersion, formatNotes, releaseNotes };
