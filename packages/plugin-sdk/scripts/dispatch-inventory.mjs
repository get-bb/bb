const rules = [
  [
    "existing",
    "context",
    /(?:ctx|appCtx|worker|Context|AppContext|HostContext)\.(?:on|once|emit|parallel|serial|bail|waterfall)/u,
  ],
  [
    "existing",
    "lifecycle",
    /(?:bb|BbPluginApi)\.onInstall|(?:bb\.events|PluginEvents)\.on/u,
  ],
  ["existing", "decisions", /(?:bb\.experimental_hooks|PluginHooks)\.on/u],
  ["existing", "resources", /bb\.sdk\.subscribe|PluginBbSdk\.subscribe/u],
  [
    "existing",
    "service-events",
    /(?:bb\.realtime|PluginRealtime)\.publish|useRealtime|PluginSdkApp\.useRealtime/u,
  ],
  [
    "existing",
    "agent-configuration",
    /(?:bb\.agents|ctx\.agents|PluginAgents|Agents)\.configure/u,
  ],
  [
    "existing",
    "agent-instructions",
    /(?:bb\.agents|PluginAgents)\.contributeInstructions|(?:ctx\.agents|Agents)\.instructions/u,
  ],
  [
    "existing",
    "agent-workspace-sources",
    /(?:bb\.agents|PluginAgents)\.experimental_contributeWorkspaceSources/u,
  ],
  [
    "existing",
    "agent-mcp",
    /(?:bb\.agents|PluginAgents)\.experimental_contributeMcpServers|(?:ctx\.agents|Agents)\.mcpServers/u,
  ],
  [
    "existing",
    "provider-health",
    /(?:bb\.providers|PluginProviders)\.experimental_contributeEnvHealth|(?:ctx\.providers\.byId\(\)|Provider)\.contributeEnvHealth/u,
  ],
  [
    "existing",
    "provider-environment",
    /(?:bb\.providers|PluginProviders)\.experimental_contributeEnv|(?:ctx\.providers\.byId\(\)|Provider)\.contributeEnv/u,
  ],
  [
    "scoped",
    "settings",
    /(?:PluginSettingsHandle|ctx\.settings\.define\(\))\.onChange/u,
  ],
  [
    "scoped",
    "worker-exit",
    /ExperimentalHostClient\.experimental_onWorkerExit|ctx\.remote\.host\(\)\.onWorkerExit/u,
  ],
  [
    "scoped",
    "worker-signal",
    /ExperimentalHostClient\.experimental_onSignal|ctx\.remote\.host\(\)\.onSignal/u,
  ],
  ["scoped", "app-realtime", /PluginBrowserBbSdk\.subscribe/u],
  ["scoped", "composer-submit", /PluginComposerApi\.onSubmitted/u],
  ["scoped", "page-message", /ExperimentalPluginBrowserPage\.onMessage/u],
  [
    "scoped",
    "form-shortcuts",
    /ExperimentalQuestionFormHost\.register(?:Action|Choice)Handler/u,
  ],
  [
    "internal",
    "tool-list",
    /(?:ExperimentalPluginToolSource|AgentToolSource)\.list/u,
  ],
  [
    "internal",
    "websocket",
    /ExperimentalPluginWebSocketHandlers\.on(?:Open|Message|Close|Error)/u,
  ],
  [
    "internal",
    "provider-bridge",
    /(?:ProviderBridgeDefinition|ProviderBridgeEntry|experimental_acpProviderBridge)\.(?:onClose|onSigint|onSigterm|handleLine)|experimental_PluginServerBridgeHost\.emit/u,
  ],
  [
    "keep",
    "supervision",
    /(?:bb\.background|ctx\.background|PluginBackground|Background)\.(?:service|schedule)|(?:host|ExperimentalHostRpcContext)\.experimental_retainWorker|(?:call|HostCall)\.retainWorker/u,
  ],
  [
    "keep",
    "operations",
    /(?:bb\.experimental_(?:environments|serverAccess)|PluginEnvironments|PluginServerAccess)\.recheck|(?:bb\.ui|PluginUi)\.requestInput|ctx\.interactions\.request|(?:ctx|appCtx)\.use|ctx\.remote\.(?:host|connect)/u,
  ],
  [
    "keep",
    "queue",
    /(?:bb\.experimental_hooks|PluginHooks|ctx\.threads\.queue|ThreadQueue)\.recheck/u,
  ],
  [
    "keep",
    "cleanup",
    /(?:bb|BbPluginApi)\.onDispose|.*\.effect|.*\.dispose|app\.contentScripts\.register|PluginAppContentScripts\.register|PluginContentScriptRegistration\.mount|.*\.signal/u,
  ],
  [
    "keep",
    "transports",
    /host\.experimental_emitSignal|ExperimentalHostRpcContext\.experimental_emitSignal|(?:call|HostCall)\.emitSignal|(?:bb\.http|PluginHttp)\..+/u,
  ],
  [
    "keep",
    "watches",
    /(?:host|ExperimentalHostRpcContext)\.experimental_watch|(?:call|HostCall)\.watch|(?:bb\.rpc|PluginRpc)\.experimental_whileWatched|.*(?:DesktopBrowsersArea|desktopBrowsers)\.subscribe/u,
  ],
  [
    "keep",
    "state",
    /.*\.(?:observe|subscribe|refresh)|(?:bb\.rpc|PluginRpc)\.experimental_invalidate(?:All)?|(?:ctx|appCtx|Context|AppContext)\.(?:service|inject)|.*\.events\.(?:list|wait|follow)|(?:PluginSdkApp\.)?useRealtimeConnectionState|useObserve/u,
  ],
  [
    "keep",
    "slots",
    /(?:app\.slots|appCtx\.slots|PluginAppSlots|AppSlots)\..+|app\.(?:composer|experimental_icons|experimental_sidebarFooter|commands)\..+/u,
  ],
  [
    "keep",
    "registries",
    /.*\.(?:register|registerTool|experimental_registerToolSource|tool|toolSource|registerMentionProvider|provide|discover|experimental_discoverRpc|define)/u,
  ],
  [
    "keep",
    "io",
    /(?:BoundedLineReaderArgs|ProviderPostInitializeRequest|MachineExecutorRequest)\.on[A-Z].+/u,
  ],
  [
    "keep",
    "ui-callbacks",
    /(?:.*Props|ExperimentalComposer.*|ExperimentalSidebar.*|Experimental.*(?:Dismiss|Registration)|SidebarFooterAction)\.on[A-Z].+/u,
  ],
].map(([status, group, pattern]) => ({
  status,
  group,
  pattern: new RegExp("^(?:" + pattern.source + ")$", "u"),
}));

export function dispatchInventory({ rows, preview }) {
  return [...rows, ...preview].map(classify);
}
function classify({
  key,
  kind,
  name,
  preview = false,
  consumers = [],
  ambiguousConsumers = [],
}) {
  const api = name.split("#").at(-1);
  const rule = name.includes("testing")
    ? undefined
    : rules.find((r) => r.pattern.test(api));
  const group =
    rule?.group ??
    (name.includes("testing")
      ? "test-helpers"
      : kind === "type"
        ? "type"
        : kind === "property"
          ? "data"
          : kind === "value"
            ? "export"
            : kind === "member"
              ? "contract-member"
              : "product-call");
  return {
    key,
    kind,
    name,
    preview,
    status:
      rule?.status ??
      (kind === "method" || kind === "property" ? "keep" : "not-selected"),
    group,
    consumers,
    ambiguousConsumers,
  };
}
