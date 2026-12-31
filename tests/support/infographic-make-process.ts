import { Catalogue } from "../../src/catalogue/catalogue.ts";
import { madeUpOutline, outlineStudio } from "./infographic.ts";

export const infographicMakeProcessPath = import.meta.path;

function killSelf(): void {
  process.kill(process.pid, "SIGKILL");
}

function killBeforeSentRecord(run: string): void {
  const names = Reflect.get(Catalogue.prototype, "folderNames");
  Reflect.defineProperty(Catalogue.prototype, "folderNames", {
    value(this: Catalogue, folder: "runs" | "artifacts" | "sent") {
      const record = this.readBytes(`${this.root}/runs/${run}.json`);
      if (
        folder === "sent" &&
        record.kind === "read" &&
        new TextDecoder().decode(record.bytes).includes('"spending"')
      )
        killSelf();
      return names.call(this, folder);
    },
  });
}

function killAtFirstSaveOf(end: string): void {
  const save = Reflect.get(Catalogue.prototype, "writeBytes");
  Reflect.defineProperty(Catalogue.prototype, "writeBytes", {
    value(this: Catalogue, path: string, bytes: Uint8Array) {
      if (path.endsWith(end)) killSelf();
      return save.call(this, path, bytes);
    },
  });
}

if (import.meta.main) {
  const [stateFolder = "", moment = "", run = "", ...yes] =
    process.argv.slice(2);
  const studio = outlineStudio(madeUpOutline, { stateFolder });
  if (moment === "before") killBeforeSentRecord(run);
  if (moment === "after") studio.drawing.onSend = killSelf;
  if (moment === "received") killAtFirstSaveOf(".source.md");
  if (moment === "half-saved") killAtFirstSaveOf(".preview.png");
  if (moment === "looking") studio.drawing.onLook = killSelf;
  await studio.run(yes);
}
