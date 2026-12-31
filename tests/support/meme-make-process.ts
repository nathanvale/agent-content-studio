import { lockStudioFor } from "./picture-program-lock-setup.ts";
import { skeleton } from "./skeleton.ts";

export const memeMakeProcessPath = import.meta.path;

if (import.meta.main) {
  const [
    stateFolder = "",
    picturesFolder = "",
    planFolder = "",
    home = "",
    ...yes
  ] = process.argv.slice(2);
  const studio = skeleton({
    stateFolder,
    imageStudioPort: () => lockStudioFor({ picturesFolder, planFolder, home }),
  });
  const { causeCode, transactionState } = await studio.run(yes);
  process.stdout.write(JSON.stringify({ causeCode, transactionState }));
}
