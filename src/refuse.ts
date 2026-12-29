/** A file that cannot be used, with the reason in words. */
export class Refused extends Error {
  readonly report: boolean;

  constructor(message: string, report = true, options?: ErrorOptions) {
    super(message, options);
    this.name = 'Refused';
    this.report = report;
  }
}
