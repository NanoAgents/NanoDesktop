import {
  operatorAccessError,
  operatorAccessHost,
  operatorInstructions,
  type OperatorAccessClient,
  type OperatorAccessV1,
} from '../../host-api/operatorAccessClient';

/** The Settings switch that lets agents drive the app through the operator API. */
export class OperatorAccessSetting {
  value = $state.raw<OperatorAccessV1 | undefined>();
  busy = $state(false);
  error = $state('');
  copied = $state(false);

  constructor(
    private readonly client: OperatorAccessClient = operatorAccessHost,
    private readonly write: (text: string) => Promise<void> = (text) => navigator.clipboard.writeText(text),
  ) {}

  async load(): Promise<void> {
    this.copied = false;
    this.error = '';
    try {
      this.value = await this.client.state();
    } catch (cause) {
      this.error = operatorAccessError(cause);
    }
  }

  async set(enabled: boolean): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    this.copied = false;
    try {
      this.value = await this.client.set(enabled);
    } catch (cause) {
      this.error = operatorAccessError(cause);
      // Show what is really in effect after a refusal.
      this.value = await this.client.state().catch(() => this.value);
    } finally {
      this.busy = false;
    }
  }

  async copyInstructions(): Promise<void> {
    const file = this.value?.connectionFile;
    if (!file) return;
    try {
      await this.write(operatorInstructions(file));
      this.copied = true;
    } catch {
      this.copied = false;
    }
  }
}
