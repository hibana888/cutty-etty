/**
 * Minimal CSInterface wrapper for Adobe CEP panels.
 */
function CSInterface() {}

CSInterface.prototype.evalScript = function (script, callback) {
  if (window.__adobe_cep__ && typeof window.__adobe_cep__.evalScript === "function") {
    window.__adobe_cep__.evalScript(script, callback || function () {});
  } else {
    if (callback) callback("CEP_UNAVAILABLE");
  }
};

CSInterface.prototype.getSystemPath = function (pathType) {
  if (window.__adobe_cep__ && typeof window.__adobe_cep__.getSystemPath === "function") {
    return window.__adobe_cep__.getSystemPath(pathType);
  }
  return "";
};
