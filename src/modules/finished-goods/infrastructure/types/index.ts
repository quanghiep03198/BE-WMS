export type RFIDSearchParams = {
	_page: number
	_limit: number
	'epc:contains'?: string
	'inbound_device_sn:eq'?: string
	'outbound_device_sn:eq'?: string
	'mo_no:eq'?: string
	'shoes_style:eq'?: string
	'color_sn:eq'?: string
	'size_numcode:eq'?: string
}
