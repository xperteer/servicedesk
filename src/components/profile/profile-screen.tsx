"use client";

import { Avatar } from "@/components/ui/misc";
import type { SessionUser } from "@/lib/context";
import { ROLE_LABEL } from "@/lib/labels";
import { AvatarSettings } from "./avatar-settings";
import { NotificationSettings } from "./notification-settings";

/** Mein Profil: Angaben aus Entra ID (nur lesend) und die persönlichen Benachrichtigungen. */
export function ProfileScreen({ user }: { user: SessionUser }) {
  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl px-5 py-5 max-sm:px-3 max-sm:py-3">
        <header className="mb-4 flex items-center gap-3">
          <Avatar name={user.name} size={44} />
          <div className="min-w-0">
            <h1 className="truncate text-[17px] font-semibold">Mein Profil</h1>
            <p className="truncate text-[13px] text-ink-2">
              {user.name} · {user.email} · {ROLE_LABEL[user.role]}
            </p>
          </div>
        </header>
        <AvatarSettings user={user} />
        <NotificationSettings />
      </div>
    </div>
  );
}
