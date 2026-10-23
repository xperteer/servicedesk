import type { Metadata } from "next";
import { ProfileScreen } from "@/components/profile/profile-screen";
import { requireCtx } from "@/modules/auth/current";

export const metadata: Metadata = { title: "Mein Profil" };

export default async function ProfilePage() {
  const ctx = await requireCtx("/profile");
  return <ProfileScreen user={ctx.user!} />;
}
