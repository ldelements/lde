import { Distribution } from './distribution.js';

export interface Publisher {
  readonly iri: URL;
  readonly name: Record<string, string>;
}

export interface Creator {
  readonly iri: URL;
  readonly name: Record<string, string>;
}

export interface DatasetArguments {
  iri: URL;
  title?: Record<string, string>;
  description?: Record<string, string>;
  language?: string[];
  license?: URL;
  distributions: Distribution[];
  creator?: Creator[];
  publisher?: Publisher;
}

export class Dataset {
  readonly iri: URL;
  readonly title: Record<string, string>;
  readonly description?: Record<string, string>;
  readonly language: string[];
  readonly license?: URL;
  readonly distributions: Distribution[];
  readonly creator: Creator[];
  readonly publisher?: Publisher;

  constructor(options: DatasetArguments) {
    this.iri = options.iri;
    this.title = options.title ?? { '': '' };
    this.description = options.description;
    this.language = options.language ?? [];
    this.license = options.license;
    this.distributions = options.distributions;
    this.creator = options.creator ?? [];
    this.publisher = options.publisher;
  }

  /**
   * A dataset read from one file on this machine, identified by the file’s URL.
   * Moving the file therefore makes it a different dataset; for an identity that
   * survives a move, pass a {@link Distribution.localFile} to the constructor
   * with your own IRI.
   *
   * Only call this for paths you trust: see {@link Distribution.localPath}.
   *
   * @param path Path of the file, relative to the working directory or absolute.
   * @throws When the extension names no RDF format; see
   *   {@link Distribution.localFile}.
   */
  public static localFile(path: string) {
    const distribution = Distribution.localFile(path);

    return new this({
      // A copy, so changing one URL in place never changes the other.
      iri: new URL(distribution.accessUrl),
      distributions: [distribution],
    });
  }

  /**
   * The distributions to read the dataset from when the data must conform to
   * one of `profiles`, such as an application profile: those that declare one
   * of `profiles` in {@link Distribution.conformsTo} if any does, otherwise
   * all of them.
   *
   * A publisher who declares the profile on some distributions has said where
   * that data is, so the others are left out, even as a fallback: they may
   * hold other data models that would not conform. Without such a
   * declaration nothing tells the distributions apart: `conformsTo` also
   * lists protocols and formats, which say nothing about the data model.
   *
   * @param profiles The acceptable profiles; when empty, all distributions.
   */
  public distributionsConformingTo(profiles: readonly URL[]): Distribution[] {
    const declaring = this.distributions.filter((distribution) =>
      distribution.conformsToAny(profiles),
    );
    return declaring.length > 0 ? declaring : [...this.distributions];
  }

  /**
   * The distributions that can be downloaded rather than queried, compressed
   * ones first, then by access URL, so the order never depends on the one they
   * were described in.
   *
   * @param profiles Narrow them first with {@link distributionsConformingTo}.
   */
  public getDownloadDistributions(
    profiles: readonly URL[] = [],
  ): Distribution[] {
    return this.distributionsConformingTo(profiles)
      .filter(
        (distribution) =>
          !distribution.isSparql() &&
          (distribution.compressFormat !== undefined ||
            distribution.mimeType !== undefined),
      )
      .sort((a, b) => {
        const aUrl = a.accessUrl.toString();
        const bUrl = b.accessUrl.toString();
        return (
          Number(b.compressFormat !== undefined) -
            Number(a.compressFormat !== undefined) ||
          Number(aUrl > bUrl) - Number(aUrl < bUrl)
        );
      });
  }
}
