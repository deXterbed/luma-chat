import { isOllamaReachable, listLocalModels, streamChat } from "./ollama";

describe("ollama utilities", () => {
  describe("isOllamaReachable and listLocalModels", () => {
    it("are async functions", () => {
      expect(typeof isOllamaReachable).toBe("function");
      expect(typeof listLocalModels).toBe("function");
      expect(isOllamaReachable.constructor.name).toBe("AsyncFunction");
      expect(listLocalModels.constructor.name).toBe("AsyncFunction");
    });
  });

  describe("streamChat", () => {
    it("is an async function", () => {
      expect(typeof streamChat).toBe("function");
      expect(streamChat.constructor.name).toBe("AsyncFunction");
    });
  });
});
