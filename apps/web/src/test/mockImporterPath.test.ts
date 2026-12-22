import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";

// CI checks out into a path without spaces, so only this notices a Vitest upgrade dropping the patch.
it("resolves a relative browser mock from a checkout path with a space", async () => {
  const fromBrowserProvider = createRequire(
    createRequire(import.meta.url).resolve("@vitest/browser-playwright"),
  );
  const { ServerMockResolver } = await import(
    pathToFileURL(fromBrowserProvider.resolve("@vitest/mocker/node")).href
  );
  const root = path.resolve("/a checkout/web");
  const resolver = new ServerMockResolver({
    config: { root },
    moduleGraph: { getModuleById: () => undefined },
    pluginContainer: {
      resolveId: async (id: string, importer: string) => ({
        id: path.join(path.dirname(importer), id),
      }),
    },
  });

  const resolved = await resolver.resolveMockId(
    "../ui/toast",
    encodeURI(path.join(root, "chat/Row.browser.tsx")),
  );

  expect(resolved.fsPath).toBe(path.join(root, "ui/toast"));
});
