import { ref, shallowRef } from "vue";
import { desktopUpdateSnapshot } from "@/stores/desktopUpdate";

export const updateNotesVisible = ref(false);
export const updateNotesBuild = shallowRef<{ version: string; hash?: string }>();

export function openUpdateNotes() {
  const snapshot = desktopUpdateSnapshot.value;
  if (snapshot?.version) updateNotesBuild.value = { version: snapshot.version, hash: snapshot.hash };
  else if (!updateNotesBuild.value) updateNotesBuild.value = { version: import.meta.env.appVersion || "" };
  updateNotesVisible.value = true;
}
