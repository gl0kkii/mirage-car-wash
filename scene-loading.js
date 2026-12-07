export const bayAsset = {
  url: new URL('./assets/bay-interior.glb', import.meta.url).href,
  bytes: 1044952,
};

export const porscheAsset = {
  url: new URL('./Porsche-911-GT3-RS-doors.glb', import.meta.url).href,
  bytes: 62670264,
};

export const audioAssets = {
  start: { url: new URL('./assets/bay-audio-start.mp3', import.meta.url).href, bytes: 42188 },
  idle: { url: new URL('./assets/bay-audio-idle.wav', import.meta.url).href, bytes: 66608 },
  roll: { url: new URL('./assets/bay-audio-roll.mp3', import.meta.url).href, bytes: 74319 },
};

// Bytes are measured from the decoded response stream, matching the bundled file sizes.
// The remaining stages acknowledge actual work. Only the ready scene can close the ring.
const milestoneWeights = { module: 0.025, models: 0.03, compiled: 0.025, audio: 0.012 };

export function createLoadProgress(files, report) {
  const totalBytes = files.reduce((total, file) => total + file.bytes, 0);
  const received = new Map(files.map((file) => [file, 0]));
  const milestones = new Set();
  let downloaded = 0;
  let prepared = 0;

  function publish() {
    report(0.9 * downloaded / totalBytes + prepared);
  }

  function credit(file, bytes) {
    const previous = received.get(file);
    const next = Math.min(file.bytes, bytes);
    if (next <= previous) return;
    received.set(file, next);
    downloaded += next - previous;
    publish();
  }

  async function read(file) {
    const response = await fetch(file.url);
    if (!response.ok) throw new Error(`Could not load scene asset (${response.status}): ${file.url}`);
    if (!response.body) {
      const contents = await response.arrayBuffer();
      credit(file, contents.byteLength);
      return contents;
    }

    const reader = response.body.getReader();
    let contents = new Uint8Array(file.bytes);
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const end = size + value.byteLength;
        if (end > contents.byteLength) {
          const larger = new Uint8Array(Math.max(end, contents.byteLength * 2));
          larger.set(contents);
          contents = larger;
        }
        contents.set(value, size);
        size = end;
        credit(file, size);
      }
    } finally {
      reader.releaseLock();
    }

    return size === contents.byteLength ? contents.buffer : contents.buffer.slice(0, size);
  }

  function stage(name) {
    const weight = milestoneWeights[name];
    if (weight === undefined || milestones.has(name)) return;
    milestones.add(name);
    prepared += weight;
    publish();
  }

  return { read, stage, settle: (file) => credit(file, file.bytes) };
}
