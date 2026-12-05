use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;

use super::{LinkId, LinkMetadata, LinkNetwork, LinkType};

const MAXIMUM_WORK: usize = 4_000_000;

struct Node {
    role: Role,
    references: Vec<usize>,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Role {
    Known(Option<LinkType>),
    Missing,
}

struct Partition {
    nodes: Vec<Node>,
    classes: Vec<usize>,
    root_positions: Vec<usize>,
}

fn charge(work: &mut usize, amount: usize) -> Result<(), String> {
    *work = work.saturating_add(amount);
    if *work > MAXIMUM_WORK {
        return Err("link structure work limit exceeded".to_owned());
    }
    Ok(())
}

fn position_of(
    id: LinkId,
    positions: &mut BTreeMap<LinkId, usize>,
    pending: &mut Vec<LinkId>,
    work: &mut usize,
) -> Result<usize, String> {
    let position = match positions.entry(id) {
        std::collections::btree_map::Entry::Occupied(entry) => *entry.get(),
        std::collections::btree_map::Entry::Vacant(entry) => {
            charge(work, 1)?;
            pending.push(id);
            *entry.insert(pending.len() - 1)
        }
    };
    Ok(position)
}

fn connect(
    role: Option<LinkType>,
    references: &[LinkId],
    positions: &mut BTreeMap<LinkId, usize>,
    pending: &mut Vec<LinkId>,
    work: &mut usize,
) -> Result<Node, String> {
    charge(work, references.len())?;
    let references = references
        .iter()
        .map(|&id| position_of(id, positions, pending, work))
        .collect::<Result<_, _>>()?;
    Ok(Node {
        role: Role::Known(role),
        references,
    })
}

fn connect_pending(
    network: &LinkNetwork,
    positions: &mut BTreeMap<LinkId, usize>,
    pending: &mut Vec<LinkId>,
    nodes: &mut Vec<Node>,
    work: &mut usize,
    allow_missing: bool,
) -> Result<(), String> {
    while let Some(&id) = pending.get(nodes.len()) {
        let node = match network.link(id) {
            Some(link) => connect(
                link.metadata().link_type(),
                link.references(),
                positions,
                pending,
                work,
            )?,
            None if allow_missing => Node {
                role: Role::Missing,
                references: Vec::new(),
            },
            None => return Err(format!("unresolved link reference {id}")),
        };
        nodes.push(node);
    }
    Ok(())
}

fn partition(
    network: &LinkNetwork,
    roots: &[LinkId],
    proposed: Option<(LinkType, &[LinkId])>,
) -> Result<Partition, String> {
    let mut positions = BTreeMap::new();
    let mut pending = Vec::new();
    let mut nodes = Vec::new();
    let mut work = 0;
    let proposal = proposed
        .map(|(role, references)| {
            connect(
                Some(role),
                references,
                &mut positions,
                &mut pending,
                &mut work,
            )
        })
        .transpose()?;
    if proposal.is_some() {
        connect_pending(
            network,
            &mut positions,
            &mut pending,
            &mut nodes,
            &mut work,
            false,
        )?;
    }
    let root_positions = roots
        .iter()
        .map(|&id| position_of(id, &mut positions, &mut pending, &mut work))
        .collect::<Result<_, _>>()?;
    connect_pending(
        network,
        &mut positions,
        &mut pending,
        &mut nodes,
        &mut work,
        proposal.is_some(),
    )?;
    nodes.extend(proposal);
    let pass_cost = nodes.iter().map(|node| 1 + node.references.len()).sum();
    let mut classes = vec![0; nodes.len()];
    let mut count = 0;
    loop {
        charge(&mut work, pass_cost)?;
        let mut ranks = BTreeMap::new();
        classes = nodes
            .iter()
            .zip(&classes)
            .map(|(node, &class)| {
                let successors: Vec<_> = node
                    .references
                    .iter()
                    .map(|&index| classes[index])
                    .collect();
                let rank = ranks.len();
                *ranks.entry((node.role, class, successors)).or_insert(rank)
            })
            .collect();
        if count == ranks.len() {
            return Ok(Partition {
                nodes,
                classes,
                root_positions,
            });
        }
        count = ranks.len();
    }
}

impl LinkNetwork {
    /// Returns the ordered rooted bisimulation quotient independently of names
    /// and storage identifiers. Link roles and ordered reference slots are observed.
    ///
    /// # Errors
    ///
    /// Returns an error for an unresolved reachable reference or exhausted work.
    pub fn structural_identity(&self, id: LinkId) -> Result<String, String> {
        let Partition { nodes, classes, .. } = partition(self, &[id], None)?;
        let mut numbers = BTreeMap::from([(classes[0], 0)]);
        let mut pending = vec![0];
        let mut output = String::from("link structure 1 [");
        let mut cursor = 0;
        while let Some(&position) = pending.get(cursor) {
            let node = &nodes[position];
            if cursor != 0 {
                output.push(',');
            }
            output.push_str("[\"");
            if let Role::Known(Some(role)) = node.role {
                write!(output, "{role}").expect("writing to a String never fails");
            }
            output.push('"');
            for &reference in &node.references {
                let number = *numbers.entry(classes[reference]).or_insert_with(|| {
                    pending.push(reference);
                    pending.len() - 1
                });
                write!(output, ",{number}").expect("writing to a String never fails");
            }
            output.push(']');
            cursor += 1;
        }
        output.push(']');
        Ok(output)
    }

    /// Finds an anonymous link with the given ordered structure.
    ///
    /// # Errors
    ///
    /// Returns an error for an unresolved reference or exhausted work.
    pub fn find_structural_link(
        &self,
        references: &[LinkId],
        link_type: LinkType,
    ) -> Result<Option<LinkId>, String> {
        let metadata = LinkMetadata::new().with_link_type(link_type);
        let declared: BTreeSet<_> = self.declared_names.values().copied().collect();
        let candidates: Vec<_> = self
            .links()
            .filter(|link| {
                link.metadata() == &metadata
                    && link.references().len() == references.len()
                    && !declared.contains(&link.id())
            })
            .map(super::Link::id)
            .collect();
        let Partition {
            classes,
            root_positions,
            ..
        } = partition(self, &candidates, Some((link_type, references)))?;
        let proposed = classes.last().expect("proposed structure has a class");
        Ok(candidates
            .into_iter()
            .zip(root_positions)
            .find(|(_, position)| classes[*position] == *proposed)
            .map(|(id, _)| id))
    }

    /// Interns a closed anonymous structure, retaining named and sourced occurrences.
    ///
    /// # Errors
    /// Returns an error before insertion for an unresolved reference or exhausted work.
    pub fn insert_structural_link(
        &mut self,
        references: &[LinkId],
        link_type: LinkType,
    ) -> Result<LinkId, String> {
        if let Some(id) = self.find_structural_link(references, link_type)? {
            return Ok(id);
        }
        if self.next_id == u64::MAX {
            return Err("link identifier space exhausted".to_owned());
        }
        Ok(self.insert_dynamic_link(references, LinkMetadata::new().with_link_type(link_type)))
    }

    /// Inserts a labeled relation whose label role is expressed by two self references.
    ///
    /// # Errors
    ///
    /// Returns an error when the label name already identifies a different link.
    pub fn insert_structural_field(
        &mut self,
        parent: LinkId,
        label: &str,
        child: LinkId,
    ) -> Result<LinkId, String> {
        let label_link = self
            .find_term(label)
            .unwrap_or_else(|| self.insert_typed_point(label, LinkType::Field, None));
        let point = self
            .link(label_link)
            .ok_or_else(|| format!("missing field label: {label}"))?;
        let references = point.references();
        if point.metadata().link_type() != Some(LinkType::Field)
            || point.metadata().term() != Some(label)
            || references.is_empty()
            || references.len() > 2
            || !references.iter().all(|&reference| reference == label_link)
        {
            return Err(format!("name already identifies a different link: {label}"));
        }
        if references.len() == 1 {
            self.set_references(label_link, &[label_link, label_link]);
        }
        Ok(self.insert_link(
            [parent, label_link, child],
            LinkMetadata::new().with_link_type(LinkType::Field),
        ))
    }
}
