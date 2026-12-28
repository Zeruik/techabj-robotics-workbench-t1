import { readRecording, writeRecording } from "./recording.ts";
const worker = self as unknown as {
  onmessage: (event: MessageEvent) => void;
  postMessage: (data: unknown, transfer?: Transferable[]) => void;
};
worker.onmessage = async ({ data }) => {
  try {
    if (data.op === "import") {
      if (data.file.size > 192 * 1024 * 1024) throw Error("192 MiB");
      const result = readRecording(
        new Uint8Array(await data.file.arrayBuffer()),
        data.bindings,
      );
      worker.postMessage({ result });
    } else {
      const result = await writeRecording(data.samples);
      worker.postMessage({ result }, [result.buffer]);
    }
  } catch (error) {
    worker.postMessage({ error: String(error).slice(0, 200) });
  }
};
