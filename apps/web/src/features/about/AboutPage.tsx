// The About page: what Live Market Charts is, its GPL-3.0-only licence, the downloadable source
// archive of the running build (AGPL network source offer; an app may leave it out), third-party
// software notices following NOTICE.md, and the non-affiliation note.
import { Download } from 'lucide-react';
import { useExtensions } from '../../app/extensions.ts';
import { useMessages } from '../../i18n/index.ts';
import { Card, Section } from '../../ui/Card.tsx';
import { ExternalLink } from '../../ui/TextLink.tsx';

const GPL_URL = 'https://www.gnu.org/licenses/gpl-3.0.html';
const AGPL_URL = 'https://www.gnu.org/licenses/agpl-3.0.html';
/**
 * The PineTS the app runs (`pinets` in `pnpm-workspace.yaml`'s catalog): a build of our fork
 * at a tag of ours, carrying the changes of docs/pinets-upstream.md (rows U7, U8, U10 and U11). A modified AGPL
 * program offers its source to everyone who uses it over a network: that tag is it.
 */
const PINETS_VERSION = '0.14.0';
const PINETS_SOURCE_URL = 'https://github.com/jfariasf87/PineTS/tree/v0.14.0-md.3';
/** PineTS's own repository, at the release our changes start from. */
const PINETS_URL = 'https://github.com/LuxAlgo/PineTS/tree/v0.14.0';
const INTER_URL = 'https://github.com/rsms/inter';
const DEGENVIEW_URL = 'https://github.com/degenview/degenview';

/** The About page (`/about`). */
export function AboutPage() {
  const m = useMessages();
  const { about: More, sourceDownload = true } = useExtensions();
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-col gap-2 px-1">
        <h1 className="text-title font-semibold">{m.common.repoName}</h1>
        <p className="text-text-secondary">{m.about.tagline}</p>
        <p className="text-text-secondary">
          {m.about.licensedPrefix}
          <ExternalLink
            href={GPL_URL}
            className="coarse:inline-flex coarse:min-h-11 coarse:items-center"
          >
            {m.about.gplOnlyName}
          </ExternalLink>
          {m.about.licensedSuffix}
        </p>
      </header>

      {More === undefined ? null : <More />}

      {sourceDownload ? (
        <Section title={m.about.sourceTitle}>
          <Card className="flex flex-col items-start gap-3 p-4">
            <p className="text-text-secondary">{m.about.sourceBody}</p>
            <a
              href="/source.tgz"
              download="live-market-charts-source.tgz"
              className="inline-flex h-8 items-center justify-center gap-2 rounded-md border border-card-border bg-control px-3 font-medium text-text transition-colors select-none hover:bg-card-hover coarse:min-h-11"
            >
              <Download size={14} aria-hidden />
              {m.about.downloadSource}
            </a>
          </Card>
        </Section>
      ) : null}

      <Section title={m.about.thirdPartyTitle}>
        <Card className="divide-y divide-separator">
          <div className="flex flex-col gap-1.5 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <h3 className="text-body font-semibold">{m.about.pinetsName}</h3>
              <span className="text-caption text-text-secondary">{m.about.pinetsMeta}</span>
            </div>
            <p className="text-text-secondary">{m.about.pinetsBody(PINETS_VERSION)}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <ExternalLink
                href={PINETS_SOURCE_URL}
                className="inline-flex items-center coarse:min-h-11"
              >
                {m.about.pinetsSourceLink}
              </ExternalLink>
              <ExternalLink href={PINETS_URL} className="inline-flex items-center coarse:min-h-11">
                {m.about.pinetsLink}
              </ExternalLink>
              <ExternalLink href={AGPL_URL} className="inline-flex items-center coarse:min-h-11">
                {m.about.agplLink}
              </ExternalLink>
            </div>
          </div>

          <div className="flex flex-col gap-1.5 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <h3 className="text-body font-semibold">{m.about.interName}</h3>
              <span className="text-caption text-text-secondary">{m.about.interMeta}</span>
            </div>
            <p className="text-text-secondary">{m.about.interBody}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <ExternalLink href={INTER_URL} className="inline-flex items-center coarse:min-h-11">
                {m.about.interLink}
              </ExternalLink>
            </div>
          </div>

          <div className="flex flex-col gap-1.5 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <h3 className="text-body font-semibold">{m.about.degenviewName}</h3>
              <span className="text-caption text-text-secondary">{m.about.degenviewMeta}</span>
            </div>
            <p className="text-text-secondary">{m.about.degenviewBody}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <ExternalLink
                href={DEGENVIEW_URL}
                className="inline-flex items-center coarse:min-h-11"
              >
                {m.about.degenviewLink}
              </ExternalLink>
              <ExternalLink href={GPL_URL} className="inline-flex items-center coarse:min-h-11">
                {m.about.gplLink}
              </ExternalLink>
            </div>
          </div>
        </Card>
      </Section>

      <p className="px-1 text-caption text-text-secondary">{m.about.nonAffiliation}</p>
    </div>
  );
}
