//! Additive family discovery. Registered support is separate from the catalog:
//! knowing a family name does not mean its host operations are wired.

use std::fmt;

use serde::{Serialize, Serializer};
use serde_json::Value;

use reqwest::header::ACCEPT;

use crate::net::API_TIMEOUT;
use crate::pkce::custody_stamp_eq;

use super::{
    Admitted, Answer, CurrentSpec, NanoCloud, NanoCloudErrorCodeV1, NanoCloudErrorV1,
    NanoCloudHostFenceV1, NanoCloudLocationContextV1, NanoCloudLocationV1, Operation, json_body,
    refuse, wire,
};

/// The operations actually registered in this host build. New families are
/// added here only in the same change that wires all of their commands.
pub(super) const IMPLEMENTED_FAMILIES: &[(&str, u64)] = &[
    ("conversations", 1),
    ("conversations", 2),
    ("business", 1),
    ("business", 2),
    ("businessbookmark", 1),
    ("businesswork", 1),
    ("personas", 1),
    ("assistantcreate", 1),
    ("departmentassistants", 1),
    ("businessknowledge", 1),
    // `cloud::rich::cases::knowledge`; the four `nano_cloud_sources_*_v1` commands.
    ("businesssources", 1),
    ("businessforms", 1),
    ("businesspeople", 1),
    ("businessusage", 1),
    ("businessdevices", 1),
    ("businessaudit", 1),
    ("workcatalog", 1),
    ("skills", 1),
    ("automation", 1),
    ("automation", 2),
    // `crate::graphs` over `graph_gate`; the ten `nano_cloud_graphs_*_v1` commands.
    ("graphs", 1),
    ("graphpage", 1),
];

/// A declared and implemented family/version pair.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct NanoCloudFamilyV2 {
    pub id: String,
    pub version: u64,
}

/// `CloudLocationContextV2` of `contracts/work-location-v2.ts`.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NanoCloudLocationContextV2 {
    pub location: NanoCloudLocationV1,
    pub account_generation: u64,
    pub families: Vec<NanoCloudFamilyV2>,
    /// Opaque host-issued stamp of the adopted cloud ownership boundary.
    /// Always populated by `NanoCloud::context_v2()` when `context` is `Some`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custody_stamp: Option<String>,
}

impl fmt::Debug for NanoCloudLocationContextV2 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NanoCloudLocationContextV2")
            .field("location", &self.location)
            .field("account_generation", &self.account_generation)
            .field("families", &self.families)
            .field(
                "custody_stamp",
                &self.custody_stamp.as_ref().map(|_| "<redacted>"),
            )
            .finish()
    }
}

/// Context protocol 3 (`NANO_CLOUD_CONTEXT_PROTOCOL_V3` of
/// `contracts/work-location-v1.ts`): the `protocol` of both context answers.
/// `nano_cloud_context_v1` answered 1 and `nano_cloud_context_v2` answered 2
/// before the host issued custody stamps; 3 adds the required opaque
/// `custodyStamp` that every cloud fence repeats. A WebView of protocol 3
/// refuses any other value (an older host) and an older WebView refuses 3, so
/// no cloud fence is built across the two. Independent of the stream protocol.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NanoCloudContextProtocolV3;

impl Serialize for NanoCloudContextProtocolV3 {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_u8(3)
    }
}

/// `nano_cloud_context_v2` (context protocol 3); no new cloud identity or
/// credential authority.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NanoCloudContextAnswerV2 {
    pub protocol: NanoCloudContextProtocolV3,
    pub context: Option<NanoCloudLocationContextV2>,
}

impl NanoCloud {
    /// Both IPC versions are projections of this one authorized read. The
    /// returned v2 capabilities cannot come from a later mutable context.
    pub(super) async fn paired_context(
        &self,
    ) -> Answer<Option<(NanoCloudLocationContextV1, NanoCloudLocationContextV2)>> {
        let epoch = self.shared.lock().epoch;
        let Some(custody) = self.gate() else {
            // A transient outage admits no reads, but does not end an
            // unchanged owner's custody. Generation and cloud_epoch cover
            // every workspace and entitlement change, including A-B-A.
            let account = self.account().cloud_custody();
            if !self.shared.safe_mode
                && !account.signed_in
                && account.eligible
                && self.shared.lock().current.as_ref().is_some_and(|current| {
                    current.spec.custody.generation == account.generation
                        && current.spec.custody.epoch == account.epoch
                        && Some(&current.spec.custody.workspace) == account.workspace.as_ref()
                })
            {
                return Ok(None);
            }
            let _ = self.shared.replace_current(epoch, None)?;
            return Ok(None);
        };
        if !self.offered(custody.generation).await? {
            let _ = self.shared.replace_current(epoch, None)?;
            return Ok(None);
        }
        let url = self.url(&custody.workspace, &["context"]);
        let reply = self
            .request(Operation::Context, custody.generation, |http, token| {
                http.get(url.clone())
                    .bearer_auth(token)
                    .header(ACCEPT, "application/json")
                    .timeout(API_TIMEOUT)
            })
            .await?;
        if let super::Reply::Refused(super::Refusal::Error(
            NanoCloudErrorCodeV1::StaleFence
            | NanoCloudErrorCodeV1::WorkspaceNotFound
            | NanoCloudErrorCodeV1::ProfileUnavailable,
        )) = reply
        {
            self.shared.end_location(epoch);
        }
        let mut pair = context(
            json_body(reply).await?,
            &custody.workspace,
            custody.generation,
            IMPLEMENTED_FAMILIES,
        )
        .map_err(|()| NanoCloudErrorV1::from(NanoCloudErrorCodeV1::UnsupportedServer))?;
        if !custody.holds(self.account().cloud_custody()) {
            return Ok(None);
        }
        let stamp = self.shared.replace_current(
            epoch,
            pair.as_ref().map(|(_, offered)| CurrentSpec {
                custody,
                key: offered.location.key(),
                profile: offered.location.profile_id.clone(),
                families: offered.families.clone(),
            }),
        )?;
        if let Some((legacy, offered)) = &mut pair {
            let Some(stamp) = stamp else {
                return refuse(NanoCloudErrorCodeV1::StaleFence);
            };
            legacy.custody_stamp = Some(stamp.clone());
            offered.custody_stamp = Some(stamp);
        }
        Ok(pair)
    }

    /// The implemented cloud-family/version pairs of the current location.
    ///
    /// # Errors
    /// The same account, transport and malformed-response refusals as context
    /// v1. Safe mode and a signed-out account return no location without I/O.
    pub async fn context_v2(&self) -> Answer<NanoCloudContextAnswerV2> {
        Ok(NanoCloudContextAnswerV2 {
            protocol: NanoCloudContextProtocolV3,
            context: self.paired_context().await?.map(|(_, offered)| offered),
        })
    }

    /// A family does not create another owner or authorization cache. Its
    /// declared implementation is checked under the same lock as the fence.
    pub(super) fn admit_family(
        &self,
        fence: &NanoCloudHostFenceV1,
        id: &str,
        version: u64,
    ) -> Answer<Admitted> {
        if self.shared.safe_mode {
            return refuse(NanoCloudErrorCodeV1::SafeMode);
        }
        let account = self.account().cloud_custody();
        let state = self.shared.lock();
        match &state.current {
            Some(current)
                if current.spec.custody.holds(account)
                    && fence.account_generation == Some(current.spec.custody.generation)
                    && fence.location == current.spec.key
                    && fence
                        .custody_stamp
                        .as_deref()
                        .is_some_and(|stamp| custody_stamp_eq(stamp, &current.custody_stamp)) =>
            {
                if !current
                    .spec
                    .families
                    .iter()
                    .any(|pair| pair.id == id && pair.version == version)
                {
                    return refuse(NanoCloudErrorCodeV1::FeatureUnavailable);
                }
                Ok(Admitted {
                    custody: current.spec.custody.clone(),
                    epoch: state.epoch,
                    profile: current.spec.profile.clone(),
                    fence: fence.clone(),
                })
            }
            _ => refuse(NanoCloudErrorCodeV1::StaleFence),
        }
    }

    /// Admits a work-catalog destination when `workcatalog@1` and at least one
    /// pair from `choices` are declared in the same custody snapshot.
    pub(super) fn admit_work_catalog_any(
        &self,
        fence: &NanoCloudHostFenceV1,
        choices: &[(&str, u64)],
    ) -> Answer<Admitted> {
        if self.shared.safe_mode {
            return refuse(NanoCloudErrorCodeV1::SafeMode);
        }
        let account = self.account().cloud_custody();
        let state = self.shared.lock();
        match &state.current {
            Some(current)
                if current.spec.custody.holds(account)
                    && fence.account_generation == Some(current.spec.custody.generation)
                    && fence.location == current.spec.key
                    && fence
                        .custody_stamp
                        .as_deref()
                        .is_some_and(|stamp| custody_stamp_eq(stamp, &current.custody_stamp)) =>
            {
                let has_catalog = current
                    .spec
                    .families
                    .iter()
                    .any(|pair| pair.id == "workcatalog" && pair.version == 1);
                let has_choice = choices.iter().any(|(id, version)| {
                    current
                        .spec
                        .families
                        .iter()
                        .any(|pair| pair.id == *id && pair.version == *version)
                });
                if !has_catalog || !has_choice {
                    return refuse(NanoCloudErrorCodeV1::FeatureUnavailable);
                }
                Ok(Admitted {
                    custody: current.spec.custody.clone(),
                    epoch: state.epoch,
                    profile: current.spec.profile.clone(),
                    fence: fence.clone(),
                })
            }
            _ => refuse(NanoCloudErrorCodeV1::StaleFence),
        }
    }
}

/// The same validated HTTP response supplies both projections. v1 remains
/// byte-compatible; new supported pairs are normalized so response reordering
/// alone does not change custody. Duplicate/invalid pairs are refused by the
/// existing context parser, including duplicates of a future unknown family.
pub(super) fn context(
    value: Value,
    workspace: &str,
    generation: u64,
    implemented: &[(&str, u64)],
) -> Result<Option<(NanoCloudLocationContextV1, NanoCloudLocationContextV2)>, ()> {
    let Some(base) = wire::context(value.clone(), workspace, generation)? else {
        return Ok(None);
    };
    let entries = value.get("families").and_then(Value::as_array).ok_or(())?;
    let mut families = Vec::new();
    for entry in entries {
        let id = entry.get("id").and_then(Value::as_str).ok_or(())?;
        let version = entry.get("version").and_then(Value::as_u64).ok_or(())?;
        if implemented.contains(&(id, version)) {
            families.push(NanoCloudFamilyV2 {
                id: id.to_owned(),
                version,
            });
        }
    }
    // Both extended views depend on a declared v1 baseline.
    for family in ["automation", "business"] {
        if !families
            .iter()
            .any(|pair| pair.id == family && pair.version == 1)
        {
            families.retain(|pair| pair.id != family || pair.version != 2);
        }
    }
    // A personal report mark, regular work cases and company sources of an
    // open case all build on business/2
    // (desk, receipts and case views). Without business/2 they are ignored.
    if !families
        .iter()
        .any(|pair| pair.id == "business" && pair.version == 2)
    {
        families.retain(|pair| {
            pair.id != "businessbookmark"
                && pair.id != "businesswork"
                && pair.id != "businesssources"
        });
    }
    families.sort();
    let current = NanoCloudLocationContextV2 {
        location: base.location.clone(),
        account_generation: base.account_generation,
        families,
        custody_stamp: None,
    };
    Ok(Some((base, current)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn document(families: Value) -> Value {
        json!({"accountId":"synthetic-owner","workspaceId":"ws_1","profileId":"prf_1","families":families})
    }

    #[test]
    fn advertisement_requires_an_implemented_pair_and_preserves_v1() {
        let value = document(json!([
            {"id":"conversations","version":1},
            {"id":"conversations","version":2},
            {"id":"graphs","version":1},
            {"id":"future","version":55}
        ]));
        let v1 = wire::context(value.clone(), "ws_1", 7).unwrap().unwrap();
        let (projected, offered) = context(value, "ws_1", 7, &[("conversations", 1)])
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::to_value(v1).unwrap(),
            serde_json::to_value(projected).unwrap()
        );
        assert_eq!(
            offered.families,
            vec![NanoCloudFamilyV2 {
                id: "conversations".into(),
                version: 1
            }]
        );
    }

    #[test]
    fn supported_versions_coexist_and_reordering_keeps_the_same_context() {
        let mut families = vec![
            json!({"id":"conversations","version":1}),
            json!({"id":"graphs","version":1}),
            json!({"id":"conversations","version":2}),
        ];
        let support = &[("conversations", 1), ("conversations", 2), ("graphs", 1)];
        let first = context(document(json!(families)), "ws_1", 7, support).unwrap();
        families.reverse();
        assert_eq!(
            first,
            context(document(json!(families)), "ws_1", 7, support).unwrap()
        );
        assert_eq!(first.unwrap().1.families.len(), support.len());
    }

    #[test]
    fn report_mark_needs_the_report_view_and_an_older_server_offers_none() {
        let offered = |families: Value| {
            context(document(families), "ws_1", 7, IMPLEMENTED_FAMILIES)
                .unwrap()
                .unwrap()
                .1
                .families
                .iter()
                .any(|pair| pair.id == "businessbookmark" && pair.version == 1)
        };
        let base = [
            json!({"id":"conversations","version":1}),
            json!({"id":"business","version":1}),
        ];
        let mark = json!({"id":"businessbookmark","version":1});
        let report = json!({"id":"business","version":2});
        // A server before migration 367 declares no mark: nothing to show or call.
        assert!(!offered(json!([base[0], base[1], report])));
        assert!(!offered(json!([base[0], base[1], mark])));
        assert!(!offered(json!([base[0], report, mark])));
        assert!(offered(json!([base[0], base[1], report, mark])));
        // A future version is ignored rather than guessed.
        assert!(!offered(
            json!([base[0], base[1], report, {"id":"businessbookmark","version":2}])
        ));
    }

    #[test]
    fn malformed_declarations_and_wrong_owner_fail_before_adoption() {
        for families in [
            json!([{"id":"conversations","version":1},{"id":"future","version":1},{"id":"future","version":1}]),
            json!([{"id":"conversations","version":"1"}]),
        ] {
            assert!(context(document(families), "ws_1", 7, IMPLEMENTED_FAMILIES).is_err());
        }
        assert!(
            context(
                document(json!([{"id":"conversations","version":1}])),
                "ws_2",
                7,
                IMPLEMENTED_FAMILIES
            )
            .is_err()
        );
        assert!(
            context(
                document(json!([{"id":"graphs","version":1}])),
                "ws_1",
                7,
                IMPLEMENTED_FAMILIES
            )
            .unwrap()
            .is_none()
        );
    }

    #[test]
    fn company_sources_need_the_case_scope_and_ignore_navigation() {
        let offered = |families: Value| {
            context(document(families), "ws_1", 7, IMPLEMENTED_FAMILIES)
                .unwrap()
                .unwrap()
                .1
                .families
                .iter()
                .any(|pair| pair.id == "businesssources" && pair.version == 1)
        };
        let base = [
            json!({"id":"conversations","version":1}),
            json!({"id":"business","version":1}),
        ];
        let sources = json!({"id":"businesssources","version":1});
        let report = json!({"id":"business","version":2});
        let navigation = json!({"id":"businessknowledge","version":1});
        assert!(offered(json!([base[0], base[1], report, sources])));
        // Without business/2 there is no case scope to read sources under.
        assert!(!offered(json!([base[0], base[1], sources])));
        // The navigation family of 0.3.37 does not imply sources; a future version is ignored.
        assert!(!offered(json!([base[0], base[1], report, navigation])));
        assert!(!offered(
            json!([base[0], base[1], report, {"id":"businesssources","version":2}])
        ));
    }
}
