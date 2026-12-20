import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose'
import type { Model } from 'mongoose'

@Schema({
	collection: 'inventory_audit_control',
	strict: false,
	versionKey: false,
	autoCreate: false,
	autoIndex: false
})
export class InventoryAuditControl {
	@Prop({ type: String })
	_id: string

	@Prop({ type: String })
	rollback_month?: string

	@Prop({ type: Number })
	revision?: number
}

export const InventoryAuditControlSchema = SchemaFactory.createForClass(InventoryAuditControl)
export type InventoryAuditControlModel = Model<InventoryAuditControl>

@Schema({
	collection: 'inventory_audit_rollback_snapshot',
	strict: false,
	minimize: false,
	versionKey: false,
	autoCreate: false,
	autoIndex: false
})
export class InventoryAuditRollbackSnapshot {
	@Prop({ type: String })
	rollback_month: string

	@Prop({ type: String })
	mo_no: string

	@Prop({ type: String })
	year_month: string
}

export const InventoryAuditRollbackSnapshotSchema = SchemaFactory.createForClass(InventoryAuditRollbackSnapshot)
export type InventoryAuditRollbackSnapshotModel = Model<InventoryAuditRollbackSnapshot>

@Schema({
	collection: 'inventory_audit_operation_lock',
	strict: false,
	versionKey: false,
	autoCreate: false,
	autoIndex: false
})
export class InventoryAuditOperationLock {
	@Prop({ type: String })
	_id: string

	@Prop({ type: String })
	owner?: string

	@Prop({ type: Date })
	expires_at?: Date

	@Prop({ type: Date })
	fenced_at?: Date
}

export const InventoryAuditOperationLockSchema = SchemaFactory.createForClass(InventoryAuditOperationLock)
export type InventoryAuditOperationLockModel = Model<InventoryAuditOperationLock>

@Schema({
	collection: 'inventory_audit_write_guard',
	strict: false,
	versionKey: false,
	autoCreate: false,
	autoIndex: false
})
export class InventoryAuditWriteGuard {
	@Prop({ type: String })
	_id: string

	@Prop({ type: Number })
	revision?: number
}

export const InventoryAuditWriteGuardSchema = SchemaFactory.createForClass(InventoryAuditWriteGuard)
export type InventoryAuditWriteGuardModel = Model<InventoryAuditWriteGuard>
