"use client";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/misc";

export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <EmptyState
      title="Dieser Bereich konnte nicht angezeigt werden"
      hint={error.digest ? `Bitte erneut versuchen. Fehlerkennung für den Support: ${error.digest}` : "Bitte erneut versuchen."}
      action={<Button onClick={reset}>Erneut versuchen</Button>}
    />
  );
}
