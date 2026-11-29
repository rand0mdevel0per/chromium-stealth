// MV3 network blocking is performed by rules.json, not unsupported webRequestBlocking.
chrome.runtime.onInstalled.addListener(() => {
  chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: ['network_blocklist'] });
});
