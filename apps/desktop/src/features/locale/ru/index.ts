import { acpRu } from './acp';
import { activityRu } from './activity';
import { attentionRu } from './attention';
import { boardRu } from './board';
import { branchRu } from './branch';
import { chatRu } from './chat';
import { chatDocumentsRu } from './chatDocuments';
import { chatFilesRu } from './chatFiles';
import { chatPipelinesRu } from './chatPipelines';
import { classicRu } from './classic';
import { dictationRu } from './dictation';
import { executorsRu } from './executors';
import { feedRu } from './feed';
import { fusionRu } from './fusion';
import { harnessesRu } from './harnesses';
import { interactiveRu } from './interactive';
import { interfaceModeRu } from './interfaceMode';
import { linksRu } from './links';
import { macrosRu } from './macros';
import { marksRu } from './marks';
import { modelsRu } from './models';
import { nanoRu } from './nano';
import { operatorRu } from './operator';
import { companyServerRu } from './companyServer';
import { nanoBusinessRu } from './nanoBusiness';
import { cloudRichRu } from './cloudRich';
import { cloudCasesRu } from './cloudCases';
import { cloudCatalogRu } from './cloudCatalog';
import { cloudGraphsRu } from './cloudGraphs';
import { pluginsRu } from './plugins';
import { reasoningRu } from './reasoning';
import { releaseRu } from './release';
import { runsRu } from './runs';
import { sessionRu } from './session';
import { subpipelinesRu } from './subpipelines';
import { swarmRu } from './swarm';
import { swarmRunRu } from './swarmRun';
import { tailRu } from './tail';
import { teamRu } from './team';
import { triggersRu } from './triggers';
import { webDialogRu } from './webDialog';
import { webSendRu } from './webSend';
import { workbenchRu } from './workbench';

/** Russian UI copy kept per feature area, so parallel work does not share one file. */
export const featureRu: Readonly<Record<string, string>> = {
  // First: it also carries the shared graph surfaces' copy, and an existing feature translation keeps its wording.
  ...cloudGraphsRu,
  ...acpRu,
  ...activityRu,
  ...attentionRu,
  ...boardRu,
  ...branchRu,
  ...chatRu,
  ...chatFilesRu,
  ...chatDocumentsRu,
  ...chatPipelinesRu,
  ...classicRu,
  ...dictationRu,
  ...executorsRu,
  ...feedRu,
  ...fusionRu,
  ...harnessesRu,
  ...interactiveRu,
  ...interfaceModeRu,
  ...linksRu,
  ...macrosRu,
  ...marksRu,
  ...modelsRu,
  ...nanoRu,
  ...operatorRu,
  ...companyServerRu,
  ...nanoBusinessRu,
  ...cloudRichRu,
  ...cloudCasesRu,
  ...cloudCatalogRu,
  ...pluginsRu,
  ...reasoningRu,
  ...releaseRu,
  ...runsRu,
  ...sessionRu,
  ...subpipelinesRu,
  ...swarmRu,
  ...swarmRunRu,
  ...tailRu,
  ...teamRu,
  ...triggersRu,
  ...webDialogRu,
  ...webSendRu,
  ...workbenchRu,
};
