/*! Simul: the tesseract.js worker entry (Trusted Types, D161). Simul's CSP
 * requires Trusted Types, and tesseract's worker loads its engine with
 * importScripts(string), so this worker first creates a default policy that
 * lets through only this extension's own files, then loads tesseract.js. */
self.trustedTypes?.createPolicy('default', {
  createScriptURL(input) {
    const own = new URL(self.location.href);
    const url = new URL(input, own);
    if (url.protocol !== own.protocol || url.host !== own.host || url.host === '') {
      throw new TypeError(`A script URL outside the extension was refused: ${url.protocol}//${url.host}`);
    }
    return input;
  },
});
/* The engine writes its notes on what it skips in a picture ("Image too small
 * to scale!!" for a piece of a line under 3 px wide, "Line cannot be
 * recognized!!") with console.error, and Chrome lists each as an error of the
 * extension. A read that fails is the job's result, so these are debug
 * messages here (D250). The engine takes console.error when it loads. */
if (self.console) self.console.error = self.console.debug.bind(self.console);
importScripts('worker.min.js');
