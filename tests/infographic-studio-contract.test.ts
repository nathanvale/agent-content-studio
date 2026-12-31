import { infographicStudioContract } from "./support/contracts/infographic-studio.ts";
import {
  FakeNoteInfographicStudio,
  FakeOutlineInfographicStudio,
} from "./support/fakes/infographic-studio.ts";

infographicStudioContract({
  adapter: "fake that takes a note",
  findsLostPictures: true,
  takes: "note",
  make: () => new FakeNoteInfographicStudio(),
});

infographicStudioContract({
  adapter: "fake that takes an Outline",
  findsLostPictures: true,
  takes: "outline",
  make: () => new FakeOutlineInfographicStudio(),
});

infographicStudioContract({
  adapter: "fake that never lists what it drew",
  findsLostPictures: false,
  takes: "note",
  make: () => {
    const studio = new FakeNoteInfographicStudio();
    studio.drawing.isLate = true;
    return studio;
  },
});
