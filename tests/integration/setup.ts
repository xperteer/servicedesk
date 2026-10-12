import { afterAll } from "vitest";
import { applyTestEnv } from "./env";

applyTestEnv();

afterAll(async () => {
  const { disconnectDb } = await import("@/lib/db");
  await disconnectDb();
});
