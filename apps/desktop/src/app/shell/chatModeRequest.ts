/** Another screen opens New chat in a mode: taken once by the composer. */
let wanted: 'swarm' | undefined;

export const chatModeRequest = {
  ask(mode: 'swarm'): void {
    wanted = mode;
  },
  take(): 'swarm' | undefined {
    const mode = wanted;
    wanted = undefined;
    return mode;
  },
};
