import { openOverlay } from "herdr";

export function openSnoozePicker(id, custom = false) {
  openOverlay({
    mod: "pbogut-spaces",
    kind: "dialog",
    width: 400,
    height: custom ? 406 : 240,
    props: { snooze: { id }, custom },
  });
}
