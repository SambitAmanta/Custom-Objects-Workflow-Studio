from __future__ import annotations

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
    THREADS_COLLECTION = "copilot_threads"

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
            self.repo.db[self.THREADS_COLLECTION].create_index(
                [
                    ("tenant_id", pymongo.ASCENDING),
                    ("principal_id", pymongo.ASCENDING),
                    ("thread_id", pymongo.ASCENDING),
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

    def delete_thread(self, thread_id: str) -> bool:
        """Soft-deletes thread metadata and all checkpoints/blobs/writes for this user."""
        thread_filter: dict[str, Any] = {"thread_id": thread_id}
        if self.principal_id:
            thread_filter["principal_id"] = self.principal_id

        meta_res = self.repo.soft_delete_many(self.THREADS_COLLECTION, thread_filter)
        ckpt_res = self.repo.soft_delete_many(self.CHECKPOINTS_COLLECTION, thread_filter)
        self.repo.soft_delete_many(self.BLOBS_COLLECTION, {"thread_id": thread_id})
        self.repo.soft_delete_many(self.WRITES_COLLECTION, {"thread_id": thread_id})
        return (meta_res.modified_count + ckpt_res.modified_count) > 0

    def upsert_thread_metadata(
        self,
        thread_id: str,
        title: str | None = None,
        preview: str | None = None,
        increment_messages: int = 0,
    ) -> dict[str, Any]:
        """Creates or updates per-user thread metadata for sidebar conversation history."""
        now = timezone.now().isoformat()
        query: dict[str, Any] = {"thread_id": thread_id}
        if self.principal_id:
            query["principal_id"] = self.principal_id

        existing = self.repo.find_one(self.THREADS_COLLECTION, query)
        if existing:
            updates: dict[str, Any] = {"updated_at": now}
            if preview is not None:
                updates["preview"] = preview[:140]
            if increment_messages:
                updates["message_count"] = (
                    int(existing.get("message_count", 0)) + increment_messages
                )
            self.repo.update_one(self.THREADS_COLLECTION, query, {"$set": updates})
            return {**existing, **updates}

        raw_title = (title or "New conversation").strip()
        clean_title = raw_title if len(raw_title) <= 64 else f"{raw_title[:61].rstrip()}..."
        doc = {
            "thread_id": thread_id,
            "principal_id": self.principal_id or "anonymous",
            "title": clean_title,
            "preview": (preview or raw_title)[:140],
            "message_count": max(increment_messages, 1),
            "created_at": now,
            "updated_at": now,
        }
        self.repo.insert_one(self.THREADS_COLLECTION, doc)
        return doc

    def list_threads(self, limit: int = 30) -> list[dict[str, Any]]:
        """Lists active conversation threads belonging strictly to the active principal."""
        query: dict[str, Any] = {}
        if self.principal_id:
            query["principal_id"] = self.principal_id
        cursor = (
            self.repo.find(self.THREADS_COLLECTION, query)
            .sort("updated_at", pymongo.DESCENDING)
            .limit(limit)
        )
        return [
            {
                "thread_id": d["thread_id"],
                "title": d.get("title") or "Conversation",
                "preview": d.get("preview") or "",
                "message_count": int(d.get("message_count", 0)),
                "created_at": d.get("created_at"),
                "updated_at": d.get("updated_at"),
            }
            for d in cursor
        ]

    def get_thread_metadata(self, thread_id: str) -> dict[str, Any] | None:
        query: dict[str, Any] = {"thread_id": thread_id}
        if self.principal_id:
            query["principal_id"] = self.principal_id
        doc = self.repo.find_one(self.THREADS_COLLECTION, query)
        if not doc:
            return None
        return {
            "thread_id": doc["thread_id"],
            "title": doc.get("title") or "Conversation",
            "preview": doc.get("preview") or "",
            "message_count": int(doc.get("message_count", 0)),
            "created_at": doc.get("created_at"),
            "updated_at": doc.get("updated_at"),
        }

    def rename_thread(self, thread_id: str, title: str) -> dict[str, Any] | None:
        query: dict[str, Any] = {"thread_id": thread_id}
        if self.principal_id:
            query["principal_id"] = self.principal_id
        clean = title.strip()[:120]
        if not clean:
            return None
        now = timezone.now().isoformat()
        res = self.repo.update_one(
            self.THREADS_COLLECTION,
            query,
            {"$set": {"title": clean, "updated_at": now}},
        )
        if res.matched_count == 0:
            return None
        return self.get_thread_metadata(thread_id)

    @staticmethod
    def serialize_thread_messages(checkpoint_tuple: CheckpointTuple) -> dict[str, Any]:
        """Reconstructs human-readable UI messages and any pending approval from checkpoint state."""
        channel_values = (checkpoint_tuple.checkpoint or {}).get("channel_values") or {}
        raw_messages = channel_values.get("messages") or []
        pending_write = channel_values.get("pending_write")
        approval_decision = channel_values.get("approval_decision")

        pending_approval = None
        if isinstance(pending_write, dict) and approval_decision is None:
            pending_approval = {
                "tool_call_id": pending_write.get("tool_call_id", ""),
                "tool": pending_write.get("name", ""),
                **(pending_write.get("preview") or {}),
            }

        ui_messages: list[dict[str, Any]] = []
        current_assistant: dict[str, Any] | None = None

        for idx, msg in enumerate(raw_messages):
            role = msg.get("role")
            if role == "user":
                current_assistant = None
                ui_messages.append(
                    {
                        "id": f"hist-user-{idx}",
                        "role": "user",
                        "content": str(msg.get("text") or ""),
                    }
                )
            elif role == "model":
                if current_assistant is None:
                    current_assistant = {
                        "id": f"hist-assistant-{idx}",
                        "role": "assistant",
                        "content": "",
                        "toolStatuses": [],
                    }
                    ui_messages.append(current_assistant)

                text_piece = str(msg.get("text") or "")
                if text_piece:
                    if current_assistant["content"]:
                        current_assistant["content"] += "\n"
                    current_assistant["content"] += text_piece

                for tc in msg.get("tool_calls") or []:
                    tc_name = tc.get("name")
                    if tc_name:
                        current_assistant["toolStatuses"].append(
                            {"name": tc_name, "status": "done"}
                        )

        if pending_approval is not None:
            if current_assistant is None:
                current_assistant = {
                    "id": "hist-assistant-pending",
                    "role": "assistant",
                    "content": "",
                    "toolStatuses": [],
                }
                ui_messages.append(current_assistant)
            current_assistant["approval"] = {"payload": pending_approval}

        return {
            "messages": ui_messages,
            "is_interrupted": pending_approval is not None,
        }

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
