import { DeviceProfile } from './devices'

/** Device values stay separate from host values. Native and JS coverage is per surface. */
export function buildPreScript(d: DeviceProfile, languages: string[], seed: number, nativeCapabilities: readonly string[] = []): string {
  return `(() => {
    const def = (obj, key, value) => Object.defineProperty(obj, key, { get: () => value, configurable: true });
    const navProto = typeof Navigator !== 'undefined' ? Navigator.prototype : typeof WorkerNavigator !== 'undefined' ? WorkerNavigator.prototype : null;
    if (navProto) {
      def(navProto, 'hardwareConcurrency', ${d.hardwareConcurrency});
      ${d.deviceMemory !== undefined ? `def(navProto, 'deviceMemory', ${d.deviceMemory});` : ''}
      def(navProto, 'platform', ${JSON.stringify(d.platform)});
      def(navProto, 'language', ${JSON.stringify(languages[0])});
      def(navProto, 'languages', Object.freeze(${JSON.stringify(languages)}));
      if ('maxTouchPoints' in navProto) def(navProto, 'maxTouchPoints', ${d.touchPoints});
      if ('webdriver' in navProto) def(navProto, 'webdriver', false);
    }
    if (typeof Screen !== 'undefined') {
      def(Screen.prototype, 'width', ${d.screen.width});
      def(Screen.prototype, 'height', ${d.screen.height});
      def(Screen.prototype, 'availWidth', ${d.screen.width});
      def(Screen.prototype, 'availHeight', ${d.screen.height - (d.mobile ? 0 : 40)});
      def(Screen.prototype, 'colorDepth', 24);
      def(Screen.prototype, 'pixelDepth', 24);
    }
    ${!d.mobile ? `if (typeof PluginArray !== 'undefined' && !navigator.plugins.length) {
      const plugin = (name) => Object.create(Plugin.prototype, {
        name: { value: name }, filename: { value: 'internal-pdf-viewer' },
        description: { value: 'Portable Document Format' }, length: { value: 1 }
      });
      const plugins = ['PDF Viewer','Chrome PDF Viewer','Chromium PDF Viewer'].map(plugin);
      Object.setPrototypeOf(plugins, PluginArray.prototype);
      def(navProto, 'plugins', plugins);
    }` : ''}
    ${d.browserFamily === 'safari' ? `if (typeof window !== 'undefined') window.GestureEvent = window.GestureEvent || function GestureEvent() {};` : ''}
    ${!nativeCapabilities.includes('webgl') ? `
    for (const cls of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
      if (!cls) continue;
      const original = cls.prototype.getParameter;
      cls.prototype.getParameter = function(p) {
        if (p === 0x1F00) return ${JSON.stringify(d.webglVendor)};
        if (p === 0x1F01) return ${JSON.stringify(d.webglRenderer)};
        if (p === 0x9245) return ${JSON.stringify(d.webglUnmaskedVendor)};
        if (p === 0x9246) return ${JSON.stringify(d.webglUnmaskedRenderer)};
        return Reflect.apply(original, this, [p]);
      };
    }` : ''}
    // Serialize a noisy copy; never accumulate damage in the application's canvas.
    if (typeof HTMLCanvasElement !== 'undefined') {
      const original = HTMLCanvasElement.prototype.toDataURL;
      const toBlob = HTMLCanvasElement.prototype.toBlob;
      const copy = canvas => {
        if (!canvas.width || !canvas.height || !canvas.getContext('2d')) return canvas;
        const clone = document.createElement('canvas');
        clone.width = canvas.width; clone.height = canvas.height;
        const ctx = clone.getContext('2d');
        ctx.drawImage(canvas, 0, 0);
        ${!nativeCapabilities.includes('canvas-readback') ? `
        const image = ctx.getImageData(0, 0, clone.width, clone.height);
        for (let i = 0; i < image.data.length; i += 4) {
          let r = Math.imul((i + 1) ^ ${seed >>> 0}, 0x45d9f3b) >>> 0;
          for (let c = 0; c < 3; c++) image.data[i+c] = Math.max(0, Math.min(255, image.data[i+c] + ((r >>> c) & 1 ? 1 : -1)));
        }
        ctx.putImageData(image, 0, 0);` : `
        const image = ctx.getImageData(0, 0, clone.width, clone.height);
        ctx.putImageData(image, 0, 0);`}
        return clone;
      };
      HTMLCanvasElement.prototype.toDataURL = function(...args) {
        let target = this;
        try { target = copy(this); } catch (_) { /* preserve native tainted-canvas errors */ }
        return Reflect.apply(original, target, args);
      };
      if (toBlob) HTMLCanvasElement.prototype.toBlob = function(...args) {
        let target = this;
        try { target = copy(this); } catch (_) {}
        return Reflect.apply(toBlob, target, args);
      };
    }
    ${!nativeCapabilities.includes('audio') ? `
    if (typeof AudioBuffer !== 'undefined') {
      const original = AudioBuffer.prototype.getChannelData;
      const initialized = new WeakSet();
      AudioBuffer.prototype.getChannelData = function(channel) {
        const data = Reflect.apply(original, this, [channel]);
        if (!initialized.has(data)) {
          initialized.add(data);
          for (let i = 0; i < data.length; i += 100) {
            const r = Math.imul((i + channel + 1) ^ ${seed >>> 0}, 0x45d9f3b) >>> 0;
            data[i] += (r / 0xffffffff - 0.5) * 1e-7;
          }
        }
        return data;
      };
    }` : ''}
  })();`
}
