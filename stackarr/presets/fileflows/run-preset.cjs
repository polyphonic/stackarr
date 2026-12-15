// This function is embedded in both FileFlows imports by generate.cjs. Keep it
// compatible with the FileFlows JavaScript host; no Node APIs run in the flow.
function runPreset(mode, Flow, Variables, Logger, System) {
  const hevc = mode === 'hevc';
  const root = '/app/common/stackarr-presets';
  const inbox = `${root}/${hevc ? 'hevc-inbox' : 'english-original-inbox'}`;
  const review = `${root}/review`;
  const skip = (message) => {
    Logger.ILog(`Stackarr: skipped: ${message}`);
    return 0;
  };
  const tags = (stream) => Object.fromEntries(Object.entries(stream.tags || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const language = (stream) => (tags(stream).language || '').trim().toLowerCase();
  const title = (stream) => (tags(stream).title || '').trim().toLowerCase();
  const flags = (stream) =>
    Object.keys(stream.disposition || {})
      .filter((flag) => stream.disposition[flag])
      .sort();
  const english = (stream) => ['en', 'eng'].includes(language(stream));
  let temporary;
  try {
    const source = String(Variables.file.FullName);
    const name = source.substring(source.lastIndexOf('/') + 1);
    if (source !== `${inbox}/${name}` || !/\.mkv$/i.test(name)) {
      return skip('only top-level MKV copies in the dedicated Docker inbox are eligible');
    }
    // The common mount is user-managed. Refuse links below it and never follow an inbox file symlink.
    for (const directory of [root, inbox, review]) {
      const info = new System.IO.DirectoryInfo(directory);
      if (!info.Exists || info.LinkTarget !== null) throw new Error(`Missing or linked directory: ${directory}`);
    }
    const sourceInfo = new System.IO.FileInfo(source);
    if (!sourceInfo.Exists || sourceInfo.LinkTarget !== null) throw new Error('Input must be a regular staged copy');
    const suffix = hevc ? 'hevc' : 'audio';
    const destination = `${review}/${name.slice(0, -4)}.stackarr-${suffix}.mkv`;
    if (System.IO.File.Exists(destination)) return skip('review output already exists');

    const execute = (command, argumentList, timeout) => {
      const result = Flow.Execute({ command, argumentList, timeout });
      if (!result.completed || result.exitCode !== 0) {
        throw new Error(
          `Tool failed or timed out (${result.exitCode}): ${String(result.standardError || '').slice(-500)}`
        );
      }
      return String(result.standardOutput || '');
    };
    const ffmpeg = String(Flow.GetToolPath('ffmpeg') || 'ffmpeg');
    const probe = (file) => {
      // FileFlows ships FFmpeg and FFprobe together via its FFmpeg DockerMod.
      const ffprobe = ffmpeg.endsWith('/ffmpeg') ? `${ffmpeg.slice(0, -6)}ffprobe` : 'ffprobe';
      const data = JSON.parse(
        execute(
          ffprobe,
          [
            '-v',
            'error',
            '-protocol_whitelist',
            'file',
            '-f',
            'matroska',
            '-show_streams',
            '-show_chapters',
            '-show_format',
            '-of',
            'json',
            '-i',
            file
          ],
          120
        )
      );
      if (!Array.isArray(data.streams) || !data.streams.length || !data.format || !(Number(data.format.duration) > 0)) {
        throw new Error('Incomplete Matroska probe');
      }
      return data;
    };
    const input = probe(source);
    const video = input.streams.filter((stream) => stream.codec_type === 'video');
    if (!video.some((stream) => !flags(stream).includes('attached_pic'))) return skip('no playable video');
    let keep = input.streams;
    if (hevc) {
      if (video.some((stream) => stream.codec_name === 'hevc')) return skip('already has HEVC video');
      if (
        video.length !== 1 ||
        video[0].codec_name !== 'h264' ||
        video[0].pix_fmt !== 'yuv420p' ||
        flags(video[0]).includes('attached_pic') ||
        video[0].field_order !== 'progressive' ||
        ![undefined, 'unknown', 'bt709', 'smpte170m', 'bt470bg', 'iec61966-2-1'].includes(video[0].color_transfer)
      ) {
        return skip('only single progressive 8-bit SDR AVC video is eligible');
      }
    } else {
      const audio = input.streams.filter((stream) => stream.codec_type === 'audio');
      const main = audio.some(
        (stream) =>
          english(stream) &&
          ['', 'english', 'english main', 'main', 'original', 'english original'].includes(title(stream)) &&
          flags(stream).length > 0 &&
          flags(stream).every((flag) => ['default', 'original'].includes(flag))
      );
      if (!main || audio.some((stream) => flags(stream).includes('original') && !english(stream))) {
        return skip('no unambiguous English main track, or conflicting original-language flag');
      }
      const dubLabels = {
        spa: 'spanish',
        fra: 'french',
        fre: 'french',
        deu: 'german',
        ger: 'german',
        ita: 'italian',
        por: 'portuguese',
        jpn: 'japanese',
        rus: 'russian',
        kor: 'korean',
        tha: 'thai',
        hin: 'hindi',
        zho: 'chinese',
        chi: 'chinese',
        pol: 'polish'
      };
      const isDub = (stream) => {
        if (stream.codec_type !== 'audio' || flags(stream).length) return false;
        const label = dubLabels[language(stream)];
        return (
          typeof label === 'string' &&
          title(stream) === `${label} dub` &&
          Object.keys(tags(stream)).every((key) =>
            /^(language|title|encoder|duration|bps|number_of_frames|number_of_bytes|_statistics_[a-z_]+)$/.test(key)
          )
        );
      };
      keep = keep.filter((stream) => !isDub(stream));
      if (keep.length === input.streams.length) return skip('no explicitly labelled foreign dub');
    }

    // Encode/remux to a unique sibling, validate it, then publish without overwriting.
    const ticket = String(Flow.NewGuid());
    if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(ticket))
      throw new Error('Invalid temporary file ID');
    temporary = `${review}/.stackarr-${ticket}.partial.mkv`;
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-n',
      '-xerror',
      '-threads',
      '2',
      '-protocol_whitelist',
      'file',
      '-f',
      'matroska',
      '-i',
      source
    ];
    for (const stream of keep) args.push('-map', `0:${stream.index}`);
    args.push('-map_metadata', '0', '-map_chapters', '0', '-c', 'copy');
    if (hevc)
      args.push(
        '-c:v:0',
        'libx265',
        '-preset',
        'medium',
        '-crf',
        '23',
        '-threads:v:0',
        '2',
        '-x265-params',
        'pools=2:frame-threads=2'
      );
    // FFmpeg otherwise assigns default flags when none are set.
    keep.forEach((stream, index) => args.push(`-disposition:${index}`, flags(stream).join('+') || '0'));
    args.push('-abort_on', 'empty_output', '-f', 'matroska', temporary);
    execute(ffmpeg, args, 86400);
    const output = probe(temporary);
    if (
      output.streams.length !== keep.length ||
      output.chapters?.length !== input.chapters?.length ||
      keep.some((before, i) => {
        const after = output.streams[i];
        return (
          after.codec_type !== before.codec_type ||
          after.codec_name !== (hevc && before.codec_type === 'video' ? 'hevc' : before.codec_name) ||
          flags(after).join('+') !== flags(before).join('+') ||
          language(before) !== language(after) ||
          title(before) !== title(after)
        );
      })
    ) {
      throw new Error('Review copy failed stream or chapter verification');
    }
    System.IO.File.Move(temporary, destination);
    Logger.ILog(`Stackarr: review copy prepared (${destination}); source untouched`);
    return 0;
  } catch (error) {
    Logger.ELog(`Stackarr: ${error}`);
    return -1;
  } finally {
    if (temporary && System.IO.File.Exists(temporary)) System.IO.File.Delete(temporary);
  }
}

module.exports = runPreset;
