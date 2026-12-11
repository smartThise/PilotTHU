import { Buffer } from "buffer";
import { createPilotRouter } from "../../../../server/router.mjs";
import { createCommandBridge } from "../../../../server/commandBridge.mjs";
import { createLocalStoreService, readBrainState, writeBrainState } from "../../../../server/localStores.mjs";
import { createPilotRuntime, yuketangQrStart, yuketangQrPoll } from "../entry.ts";
import { getWasherBuildingGroups, getWasherDevices } from "@onethu/portable-washer";
import { configurePlatform, nativeFetch } from "./platform.mjs";
import { createCredVault } from "./credVault.mjs";

export async function startBackend(ports) {
  configurePlatform(ports);
  const host = "127.0.0.1:" + ports.port;
  const router = await createPilotRouter({ dataDir: ports.dataDir }, {
    createPilotRuntime, createCredVault, createLocalStoreService, readBrainState, writeBrainState,
    createCommandBridge, yuketangQrStart, yuketangQrPoll, getWasherBuildingGroups, getWasherDevices,
    mobileEndpoint: { url: "http://" + host + "/cli/v1", setToken: ports.setToken },
    fetch: nativeFetch,
    log: message => console.info(message.trim()),
    async loopbackRequest(url, method, headers, body, ms) {
      const reply = await nativeFetch(url, { method, headers, body, timeoutMs: ms });
      return { status: reply.status, text: await reply.text() };
    },
    serveFrontend(_req, res) { res.statusCode = 404; res.end(); },
  });
  router.bind(ports.port);
  void router.restore().catch(() => undefined);
  return {
    close: () => router.close(),
    command: body => router.dispatchCommand(body),
    async fetch(input, init = {}) {
      init.signal?.throwIfAborted();
      const url = new URL(input, "http://" + host);
      if (url.host !== host || !url.pathname.startsWith("/__pilot/")) {
        return new Response(null, { status: 404 });
      }
      const headers = Object.fromEntries(new Headers(init.headers));
      const req = { headers: { ...headers, host }, method: (init.method ?? "GET").toUpperCase(),
        url: url.pathname + url.search,
        async readBody(limit) {
          if (typeof init.body !== "string" || Buffer.byteLength(init.body) > limit) {
            if (init.body == null) return "";
            throw Object.assign(new Error("BODY_TOO_LARGE"), { code: "BODY_TOO_LARGE" });
          }
          return init.body;
        },
      };
      const output = new Headers();
      let result;
      const res = { statusCode: 200, headersSent: false,
        setHeader(name, value) { output.set(name, value); },
        end(body) { this.headersSent = true; result = body; },
      };
      await router.handleEmbedded(req, res);
      init.signal?.throwIfAborted();
      return new Response(result, { status: res.statusCode, headers: output });
    },
  };
}
