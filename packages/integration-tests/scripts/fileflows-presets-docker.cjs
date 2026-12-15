// Linux container smoke test: pass the directory containing the two exported JSONs.
// Uses the public FileFlows scripting contract with real FFmpeg/FFprobe, not the FileFlows runner.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const root = '/app/common/stackarr-presets';
const hevc = `${root}/hevc-inbox`;
const english = `${root}/english-original-inbox`;
const review = `${root}/review`;
fs.mkdirSync(root); // Refuse a reused directory or non-synthetic inputs.
for (const dir of [hevc, english, review]) fs.mkdirSync(dir);
const command = (bin, args, timeout = 30) => {
  const result = spawnSync(bin, args, { encoding: 'utf8', timeout: timeout * 1000 });
  return {
    completed: !result.error,
    exitCode: result.status,
    standardOutput: result.stdout,
    standardError: result.stderr
  };
};
function run(bin, ...args) {
  const result = command(bin, args);
  assert.equal(result.exitCode, 0, result.standardError);
  return result.standardOutput;
}
const ff = (...args) => run('ffmpeg', '-nostdin', '-v', 'error', ...args);
const probe = (file) =>
  JSON.parse(run('ffprobe', '-v', 'error', '-show_streams', '-show_chapters', '-of', 'json', file));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const streamHash = (file, stream) =>
  ff('-i', file, '-map', `0:${stream}`, '-c', 'copy', '-f', 'hash', '-hash', 'sha256', '-');
class FileInfo {
  constructor(file) {
    this.file = file;
  }
  get Exists() {
    return fs.existsSync(this.file);
  }
  get LinkTarget() {
    return fs.lstatSync(this.file).isSymbolicLink() ? fs.readlinkSync(this.file) : null;
  }
}
const System = {
  IO: {
    DirectoryInfo: FileInfo,
    FileInfo,
    File: {
      Exists: fs.existsSync,
      Delete: fs.unlinkSync,
      Move(from, to) {
        fs.linkSync(from, to); // Same filesystem, no overwrite.
        fs.unlinkSync(from);
      }
    }
  }
};
const entries = Object.fromEntries(
  ['hevc', 'english-original-dubs'].map((id) => {
    const exported = JSON.parse(fs.readFileSync(path.join(process.argv[2], `${id}.json`), 'utf8'));
    return [id, new Function('Flow', 'Variables', 'Logger', 'System', exported.Parts[1].Model.Code)];
  })
);
function flow(id, source, status, message, execute = command) {
  const calls = [];
  const sourceHash = hash(source);
  const logger = { ILog: (s) => calls.push(s), ELog: (s) => calls.push(s) };
  const code = entries[id](
    {
      Execute: ({ command: bin, argumentList, timeout }) => execute(bin, argumentList, timeout),
      GetToolPath: () => '/usr/bin/ffmpeg',
      NewGuid: randomUUID
    },
    { file: { FullName: source } },
    logger,
    System
  );
  assert.equal(code, status, calls.join('\n'));
  assert.match(calls.join('\n'), message);
  assert.equal(hash(source), sourceHash);
  assert.ok(!fs.readdirSync(review).some((name) => name.includes('.partial.')));
}

const source = `${english}/A sample's [streams].mkv`;
const chapters = `${root}/chapters.txt`;
const subtitle = `${root}/fixture.srt`;
const attachment = `${root}/fixture.txt`;
fs.writeFileSync(
  chapters,
  ';FFMETADATA1\ntitle=Synthetic\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=400\ntitle=Intro\n'
);
fs.writeFileSync(subtitle, '1\n00:00:00,000 --> 00:00:00,400\nFixture\n');
fs.writeFileSync(attachment, 'Synthetic attachment\n');
ff(
  '-f',
  'lavfi',
  '-i',
  'testsrc2=s=96x64:r=10:d=0.5',
  '-f',
  'lavfi',
  '-i',
  'sine=d=0.5',
  '-i',
  subtitle,
  '-i',
  chapters,
  '-map',
  '0:v',
  ...Array(6).fill(['-map', '1:a']).flat(),
  '-map',
  '2:s',
  '-attach',
  attachment,
  '-metadata:s:t:0',
  'mimetype=text/plain',
  '-map_chapters',
  '3',
  '-map_metadata',
  '3',
  '-c:v',
  'libx264',
  '-threads:v',
  '1',
  '-c:a',
  'aac',
  '-c:s',
  'srt',
  '-metadata:s:a:0',
  'language=eng',
  '-metadata:s:a:0',
  'title=English Main',
  '-disposition:a:0',
  'default+original',
  '-metadata:s:a:1',
  'language=spa',
  '-metadata:s:a:1',
  'title=Spanish Dub',
  '-disposition:a:1',
  '0',
  '-metadata:s:a:2',
  'language=fra',
  '-metadata:s:a:2',
  'title=French Dub',
  '-disposition:a:2',
  'comment',
  '-metadata:s:a:3',
  'language=und',
  '-metadata:s:a:3',
  'title=Spanish Dub',
  '-disposition:a:3',
  '0',
  '-metadata:s:a:4',
  'language=ita',
  '-metadata:s:a:4',
  'title=Italian Dub',
  '-disposition:a:4',
  'visual_impaired',
  '-metadata:s:a:5',
  'language=deu',
  '-metadata:s:a:5',
  'title=German',
  '-disposition:a:5',
  '0',
  source
);
const sourceData = probe(source);

flow('english-original-dubs', source, 0, /review copy prepared/);
const audioProduct = `${review}/A sample's [streams].stackarr-audio.mkv`;
const outputData = probe(audioProduct);
assert.deepEqual(
  outputData.streams.map((s) => s.codec_type),
  ['video', 'audio', 'audio', 'audio', 'audio', 'audio', 'subtitle', 'attachment']
);
assert.deepEqual(
  outputData.streams.filter((s) => s.codec_type === 'audio').map((s) => s.tags.language || 'und'),
  ['eng', 'fra', 'und', 'ita', 'deu']
);
assert.deepEqual(outputData.chapters, sourceData.chapters);
for (const [i, j] of [0, 1, 3, 4, 5, 6, 7].entries()) assert.equal(streamHash(audioProduct, i), streamHash(source, j));
const audioHash = hash(audioProduct);
flow('english-original-dubs', source, 0, /already exists/);
assert.equal(hash(audioProduct), audioHash);

const avc = `${hevc}/input.mkv`;
fs.copyFileSync(source, avc);
flow('hevc', avc, 0, /review copy prepared/);
const hevcProduct = `${review}/input.stackarr-hevc.mkv`;
const converted = probe(hevcProduct);
assert.equal(converted.streams[0].codec_name, 'hevc');
assert.deepEqual(converted.chapters, sourceData.chapters);
assert.deepEqual(
  converted.streams.slice(1).map((s) => s.codec_type),
  sourceData.streams.slice(1).map((s) => s.codec_type)
);
for (let i = 1; i < 8; i++) assert.equal(streamHash(hevcProduct, i), streamHash(source, i));

const ready = `${hevc}/ready.mkv`;
fs.copyFileSync(hevcProduct, ready);
flow('hevc', ready, 0, /already has HEVC/);
const noMatch = `${english}/no-match.mkv`;
fs.copyFileSync(audioProduct, noMatch);
flow('english-original-dubs', noMatch, 0, /no explicitly labelled foreign dub/);
const foreign = `${english}/foreign-original.mkv`;
ff('-i', source, '-map', '0', '-c', 'copy', '-metadata:s:a:0', 'language=jpn', foreign);
flow('english-original-dubs', foreign, 0, /no unambiguous English main track/);
const ambiguous = `${english}/ambiguous-original.mkv`;
ff('-i', source, '-map', '0', '-c', 'copy', '-disposition:a:5', 'original', ambiguous);
flow('english-original-dubs', ambiguous, 0, /conflicting original-language flag/);
flow('english-original-dubs', avc, 0, /dedicated Docker inbox/);
const link = `${hevc}/linked.mkv`;
fs.symlinkSync(avc, link);
flow('hevc', link, -1, /regular staged copy/);
const failure = `${hevc}/failed.mkv`;
fs.copyFileSync(source, failure);
flow('hevc', failure, -1, /Tool failed/, (bin, args, timeout) => {
  if (bin.endsWith('/ffmpeg')) {
    fs.writeFileSync(args.at(-1), 'partial');
    return { completed: true, exitCode: 1 };
  }
  return command(bin, args, timeout);
});
assert.deepEqual(fs.readdirSync(review).sort(), [path.basename(audioProduct), path.basename(hevcProduct)].sort());
console.log(
  'Docker synthetic presets passed: HEVC, dub remux packet hashes, chapters/attachments, no overwrite, skips and failure cleanup'
);
