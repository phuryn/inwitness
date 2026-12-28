// Inwitness also prepends this to the self-hosted worker. The legacy build
// supplies the Map methods but still expects these APIs in its own global.
if (typeof Promise.withResolvers !== "function") {
  Object.defineProperty(Promise, "withResolvers", {
    configurable: true,
    writable: true,
    value: function withResolvers() {
      let resolve, reject;
      const promise = new this((onResolve, onReject) => {
        resolve = onResolve;
        reject = onReject;
      });
      return { promise, resolve, reject };
    },
  });
}

// PDF.js trims the buffers it exports for embedded and system fonts.
if (typeof ArrayBuffer.prototype.transferToFixedLength !== "function") {
  Object.defineProperty(ArrayBuffer.prototype, "transferToFixedLength", {
    configurable: true,
    writable: true,
    value: function transferToFixedLength(length = this.byteLength) {
      const result = new ArrayBuffer(length);
      const size = Math.min(this.byteLength, result.byteLength);
      new Uint8Array(result).set(new Uint8Array(this, 0, size));
      if (typeof structuredClone === "function") structuredClone(this, { transfer: [this] });
      return result;
    },
  });
}
