import { StockFlow } from '../types'

export enum StockAction {
	INBOUND = 'A',
	OUTBOUND = 'B'
}

export enum StockTransactionPurpose {
	NORMAL_IMPORT = 'A',
	NORMAL_EXPORT = 'B',
	RECYCLING = 'C',
	SCRAP = 'F'
}

export enum ProducingProcessSuffix {
	HALF_FINISHED = 'IH',
	CUTTING = 'FC',
	SHAPING = 'DH'
}

export enum FinishedGoodsEpcStatus {
	SCANNING = 'scanning',
	IN_STOCK = 'instock',
	SHIPPED = 'shipped',
	RECALLED = 'recalled'
}

export enum StockTransactionType {
	STOCK_IN = 'stock_in',
	STOCK_OUT = 'stock_out',
	RECALL = 'recall'
}

export const WAREHOUSE_STATION: Record<StockFlow, 'WH101' | 'WH103'> = {
	inbound: 'WH101',
	outbound: 'WH103'
}

export const EXCLUDED_ORDERS: Array<string> = ['13D05B006', '13A08C003']
export const EXCLUDED_EPC_PATTERN: string = '303429%'
export const EXCLUDED_EPC_PREFIX: string = '303429'
export const INTERNAL_EPC_PREFIX: string = 'E28'
export const MATCH_EPC_CHAR_LEN = 22

// export const POST_DATA_INBOUND_QUEUE = 'POST_DATA_INBOUND_QUEUE'
// export const POST_DATA_OUTBOUND_QUEUE = 'POST_DATA_OUTBOUND_QUEUE'
// export const IMPORT_DATA_QUEUE = 'IMPORT_DATA_QUEUE'
