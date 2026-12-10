import random
from collections.abc import Iterator, Sequence
from typing import Any

import pymongo
from core.repository import TenantScopedRepository
from django.utils import timezone
from langgraph.checkpoint.base import (
    WRITES_IDX_MAP,
    BaseCheckpointSaver,
    ChannelVersions,
    Checkpoint,
    CheckpointMetadata,
    CheckpointTuple,
    get_checkpoint_id,
    get_checkpoint_metadata,
)


class TenantScopedMongoCheckpointer(BaseCheckpointSaver):
    """LangGraph persistent checkpointer isolated strictly by TenantScopedRepository.

    Ensures all checkpoints, channel blobs, and pending writes are partitioned per tenant_id
    so threads can never leak or be resumed across tenant boundaries.
    """

    CHECKPOINTS_COLLECTION = "copilot_checkpoints"
    BLOBS_COLLECTION = "copilot_blobs"
    WRITES_COLLECTION = "copilot_writes"

    def __init__(self, repo: TenantScopedRepository, principal_id: str | None = None):
        super().__init__()
        self.repo = repo
        self.principal_id = str(principal_id) if principal_id else None
        self._ensure_indexes()

    def _ensure_indexes(self) -> None:
        try:
            self.repo.db[self.CHECKPOINTS_COLLECTION].create_index(
                [
                    ("tenant_id", pymongo.ASCENDING),
                    ("thread_id", pymongo.ASCENDING),
                    ("checkpoint_ns", pymongo.ASCENDING),
                    ("checkpoint_id", pymongo.ASCENDING),
                ],
                unique=True,
            )
            self.repo.db[self.BLOBS_COLLECTION].create_index(
                [
                    ("tenant_id", pymongo.ASCENDING),
                    ("thread_id", pymongo.ASCENDING),
                    ("checkpoint_ns", pymongo.ASCENDING),
                    ("channel", pymongo.ASCENDING),
                    ("version", pymongo.ASCENDING),
                ],
                unique=True,
            )
            self.repo.db[self.WRITES_COLLECTION].create_index(
                [
                    ("tenant_id", pymongo.ASCENDING),
                    ("thread_id", pymongo.ASCENDING),
                    ("checkpoint_ns", pymongo.ASCENDING),
                    ("checkpoint_id", pymongo.ASCENDING),
                    ("task_id", pymongo.ASCENDING),
                    ("idx", pymongo.ASCENDING),
                ],
                unique=True,
            )
        except Exception:
            pass

    def _load_blobs(
        self, thread_id: str, checkpoint_ns: str, versions: ChannelVersions
    ) -> dict[str, Any]:
        channel_values: dict[str, Any] = {}
        for channel, version in versions.items():
            blob_doc = self.repo.find_one(
                self.BLOBS_COLLECTION,
                {
                    "thread_id": thread_id,
                    "checkpoint_ns": checkpoint_ns,
                    "channel": channel,
                    "version": str(version),
                },
            )
            if blob_doc and blob_doc.get("blob_type") != "empty":
                raw_data = blob_doc["blob_data"]
                if isinstance(raw_data, bytearray):
                    raw_data = bytes(raw_data)
                channel_values[channel] = self.serde.loads_typed((blob_doc["blob_type"], raw_data))
        return channel_values

    def _load_pending_writes(
        self, thread_id: str, checkpoint_ns: str, checkpoint_id: str
    ) -> list[tuple[str, str, Any]]:
        docs = list(
            self.repo.find(
                self.WRITES_COLLECTION,
                {
                    "thread_id": thread_id,
                    "checkpoint_ns": checkpoint_ns,
                    "checkpoint_id": checkpoint_id,
                },
            ).sort("idx", pymongo.ASCENDING)
        )
        results: list[tuple[str, str, Any]] = []
        for doc in docs:
            raw_data = doc["write_data"]
            if isinstance(raw_data, bytearray):
                raw_data = bytes(raw_data)
            val = self.serde.loads_typed((doc["write_type"], raw_data))
            results.append((doc["task_id"], doc["channel"], val))
        return results

    def _doc_to_tuple(self, doc: dict[str, Any]) -> CheckpointTuple:
        thread_id = doc["thread_id"]
        checkpoint_ns = doc.get("checkpoint_ns", "")
        checkpoint_id = doc["checkpoint_id"]
        parent_checkpoint_id = doc.get("parent_checkpoint_id")

        ckpt_bytes = doc["checkpoint_data"]
        meta_bytes = doc["metadata_data"]
        if isinstance(ckpt_bytes, bytearray):
            ckpt_bytes = bytes(ckpt_bytes)
        if isinstance(meta_bytes, bytearray):
            meta_bytes = bytes(meta_bytes)

        checkpoint_: Checkpoint = self.serde.loads_typed((doc["checkpoint_type"], ckpt_bytes))
        metadata_: CheckpointMetadata = self.serde.loads_typed((doc["metadata_type"], meta_bytes))
        checkpoint_["channel_values"] = self._load_blobs(
            thread_id, checkpoint_ns, checkpoint_["channel_versions"]
        )
        writes = self._load_pending_writes(thread_id, checkpoint_ns, checkpoint_id)

        return CheckpointTuple(
            config={
                "configurable": {
                    "thread_id": thread_id,
                    "checkpoint_ns": checkpoint_ns,
                    "checkpoint_id": checkpoint_id,
                }
            },
            checkpoint=checkpoint_,
            metadata=metadata_,
            pending_writes=writes,
            parent_config=(
                {
                    "configurable": {
                        "thread_id": thread_id,
                        "checkpoint_ns": checkpoint_ns,
                        "checkpoint_id": parent_checkpoint_id,
                    }
                }
                if parent_checkpoint_id
                else None
            ),
        )

    def get_tuple(self, config: dict[str, Any]) -> CheckpointTuple | None:
        thread_id: str = config["configurable"]["thread_id"]
        checkpoint_ns: str = config["configurable"].get("checkpoint_ns", "")
        checkpoint_id = get_checkpoint_id(config)

        query: dict[str, Any] = {
            "thread_id": thread_id,
            "checkpoint_ns": checkpoint_ns,
        }
        if self.principal_id:
            query["principal_id"] = self.principal_id

        if checkpoint_id:
            query["checkpoint_id"] = checkpoint_id
            doc = self.repo.find_one(self.CHECKPOINTS_COLLECTION, query)
        else:
            docs = list(
                self.repo.find(self.CHECKPOINTS_COLLECTION, query)
                .sort("checkpoint_id", pymongo.DESCENDING)
                .limit(1)
            )
            doc = docs[0] if docs else None

        if not doc:
            return None
        return self._doc_to_tuple(doc)

    def list(
        self,
        config: dict[str, Any] | None,
        *,
        filter: dict[str, Any] | None = None,
        before: dict[str, Any] | None = None,
        limit: int | None = None,
    ) -> Iterator[CheckpointTuple]:
        query: dict[str, Any] = {}
        if self.principal_id:
            query["principal_id"] = self.principal_id
        if config and "configurable" in config:
            if "thread_id" in config["configurable"]:
                query["thread_id"] = config["configurable"]["thread_id"]
            if "checkpoint_ns" in config["configurable"]:
                query["checkpoint_ns"] = config["configurable"]["checkpoint_ns"]
        if before and (before_id := get_checkpoint_id(before)):
            query["checkpoint_id"] = {"$lt": before_id}

        cursor = self.repo.find(self.CHECKPOINTS_COLLECTION, query).sort(
            "checkpoint_id", pymongo.DESCENDING
        )
        if limit is not None:
            cursor = cursor.limit(limit)

        for doc in cursor:
            yield self._doc_to_tuple(doc)

    def put(
        self,
        config: dict[str, Any],
        checkpoint: Checkpoint,
        metadata: CheckpointMetadata,
        new_versions: ChannelVersions,
    ) -> dict[str, Any]:
        c = checkpoint.copy()
        thread_id = config["configurable"]["thread_id"]
        checkpoint_ns = config["configurable"].get("checkpoint_ns", "")
        values: dict[str, Any] = c.pop("channel_values")  # type: ignore[misc]

        for channel, version in new_versions.items():
            blob_type, blob_data = (
                self.serde.dumps_typed(values[channel]) if channel in values else ("empty", b"")
            )
            blob_filter = {
                "thread_id": thread_id,
                "checkpoint_ns": checkpoint_ns,
                "channel": channel,
                "version": str(version),
            }
            existing_blob = self.repo.find_one(self.BLOBS_COLLECTION, blob_filter)
            if not existing_blob:
                self.repo.insert_one(
                    self.BLOBS_COLLECTION,
                    {
                        **blob_filter,
                        "blob_type": blob_type,
                        "blob_data": blob_data,
                    },
                )

        ckpt_type, ckpt_data = self.serde.dumps_typed(c)
        meta_type, meta_data = self.serde.dumps_typed(get_checkpoint_metadata(config, metadata))
        parent_checkpoint_id = config["configurable"].get("checkpoint_id")

        ckpt_doc = {
            "thread_id": thread_id,
            "checkpoint_ns": checkpoint_ns,
            "checkpoint_id": checkpoint["id"],
            "parent_checkpoint_id": parent_checkpoint_id,
            "principal_id": self.principal_id,
            "checkpoint_type": ckpt_type,
            "checkpoint_data": ckpt_data,
            "metadata_type": meta_type,
            "metadata_data": meta_data,
            "created_at": timezone.now().isoformat(),
        }
        existing_ckpt = self.repo.find_one(
            self.CHECKPOINTS_COLLECTION,
            {
                "thread_id": thread_id,
                "checkpoint_ns": checkpoint_ns,
                "checkpoint_id": checkpoint["id"],
            },
        )
        if existing_ckpt:
            self.repo.update_one(
                self.CHECKPOINTS_COLLECTION,
                {
                    "thread_id": thread_id,
                    "checkpoint_ns": checkpoint_ns,
                    "checkpoint_id": checkpoint["id"],
                },
                {"$set": ckpt_doc},
            )
        else:
            self.repo.insert_one(self.CHECKPOINTS_COLLECTION, ckpt_doc)

        return {
            "configurable": {
                "thread_id": thread_id,
                "checkpoint_ns": checkpoint_ns,
                "checkpoint_id": checkpoint["id"],
            }
        }

    def put_writes(
        self,
        config: dict[str, Any],
        writes: Sequence[tuple[str, Any]],
        task_id: str,
        task_path: str = "",
    ) -> None:
        thread_id = config["configurable"]["thread_id"]
        checkpoint_ns = config["configurable"].get("checkpoint_ns", "")
        checkpoint_id = config["configurable"]["checkpoint_id"]

        for seq_idx, (channel, value) in enumerate(writes):
            idx = WRITES_IDX_MAP.get(channel, seq_idx)
            write_filter = {
                "thread_id": thread_id,
                "checkpoint_ns": checkpoint_ns,
                "checkpoint_id": checkpoint_id,
                "task_id": task_id,
                "idx": idx,
            }
            existing = self.repo.find_one(self.WRITES_COLLECTION, write_filter)
            if idx >= 0 and existing:
                continue

            write_type, write_data = self.serde.dumps_typed(value)
            write_doc = {
                **write_filter,
                "channel": channel,
                "write_type": write_type,
                "write_data": write_data,
                "task_path": task_path,
            }
            if existing:
                self.repo.update_one(self.WRITES_COLLECTION, write_filter, {"$set": write_doc})
            else:
                self.repo.insert_one(self.WRITES_COLLECTION, write_doc)

    def delete_thread(self, thread_id: str) -> None:
        self.repo.soft_delete(self.CHECKPOINTS_COLLECTION, {"thread_id": thread_id})

    def get_next_version(self, current: str | None, channel: Any) -> str:
        if current is None:
            current_v = 0
        elif isinstance(current, int):
            current_v = current
        else:
            current_v = int(str(current).split(".")[0])
        next_v = current_v + 1
        next_h = random.random()
        return f"{next_v:032}.{next_h:016}"
