export function purchaseOrdersSql(useCutoff: boolean): string {
	return /* SQL */ `
			WITH     CTE_PO_SOURCE AS
					(SELECT source.*,
							ROW_NUMBER() OVER (
								PARTITION BY source.po
								ORDER BY (CASE WHEN source.ship_type IS NOT NULL THEN 1 ELSE 0 END
									+ CASE WHEN source.destCountry IS NOT NULL THEN 1 ELSE 0 END) DESC,
									DATALENGTH(source.ship_type), CONVERT(NVARCHAR(MAX), source.ship_type) COLLATE Latin1_General_100_BIN2,
									DATALENGTH(source.destCountry), CONVERT(NVARCHAR(MAX), source.destCountry) COLLATE Latin1_General_100_BIN2,
									source.po_totalqty,
									DATALENGTH(source.brand), CONVERT(NVARCHAR(MAX), source.brand) COLLATE Latin1_General_100_BIN2,
									DATALENGTH(source.shoestyle_codefactory), CONVERT(NVARCHAR(MAX), source.shoestyle_codefactory) COLLATE Latin1_General_100_BIN2,
									DATALENGTH(source.shoestyle_codecust), CONVERT(NVARCHAR(MAX), source.shoestyle_codecust) COLLATE Latin1_General_100_BIN2,
									DATALENGTH(source.shoestyle_namecust), CONVERT(NVARCHAR(MAX), source.shoestyle_namecust) COLLATE Latin1_General_100_BIN2,
									DATALENGTH(source.color_sn), CONVERT(NVARCHAR(MAX), source.color_sn) COLLATE Latin1_General_100_BIN2
							) AS source_rank
					FROM DV_DATA_LAKE.dbo.dv_OrderProcessR05 AS source),
						CTE
			AS       (SELECT orp05.po,
								po_type,
								mfd.mo_no,
								orp05.po_totalqty AS order_qty,
								UPPER(orp05.ship_type) AS shipping_method,
								orp05.destCountry AS shipping_destination,
								orp05.brand AS brand_name,
								orp05.shoestyle_codefactory AS factory_shoes_style,
								CONCAT(orp05.shoestyle_codecust, '/', orp05.shoestyle_namecust) AS cust_shoes_style,
								orp05.color_sn,
								IIF(orp05.XF_Date IS NULL, NULL, CONVERT(CHAR(10), orp05.XF_Date, 126)) AS xf_date,
								wuerp_vnrd.dbo.NORMALIZE_SIZE_NUMBER(sr.size_numcode) AS size_numcode,
								sr.size_qty
						FROM   wuerp_vnrd.dbo.ta_ordermst AS ord
								INNER JOIN
								CTE_PO_SOURCE AS orp05
								ON orp05.po = IIF (ISNULL(ord.or_custpoone, '') = '', ord.or_custpo, ord.or_custpoone)
									AND orp05.source_rank = 1
								INNER JOIN
								wuerp_vnrd.dbo.ta_manufacturdet AS mfd
								ON mfd.or_no = ord.or_no
								INNER JOIN
								wuerp_vnrd.dbo.ta_ordersizerun AS osr
								ON osr.or_no = ord.or_no CROSS APPLY (VALUES ([size_numcode01], [size_qty01] - ISNULL([size_qtycancel01], 0)), ([size_numcode02], [size_qty02] - ISNULL([size_qtycancel02], 0)), ([size_numcode03], [size_qty03] - ISNULL([size_qtycancel03], 0)), ([size_numcode04], [size_qty04] - ISNULL([size_qtycancel04], 0)), ([size_numcode05], [size_qty05] - ISNULL([size_qtycancel05], 0)), ([size_numcode06], [size_qty06] - ISNULL([size_qtycancel06], 0)), ([size_numcode07], [size_qty07] - ISNULL([size_qtycancel07], 0)), ([size_numcode08], [size_qty08] - ISNULL([size_qtycancel08], 0)), ([size_numcode09], [size_qty09] - ISNULL([size_qtycancel09], 0)), ([size_numcode10], [size_qty10] - ISNULL([size_qtycancel10], 0)), ([size_numcode11], [size_qty11] - ISNULL([size_qtycancel11], 0)), ([size_numcode12], [size_qty12] - ISNULL([size_qtycancel12], 0)), ([size_numcode13], [size_qty13] - ISNULL([size_qtycancel13], 0)), ([size_numcode14], [size_qty14] - ISNULL([size_qtycancel14], 0)), ([size_numcode15], [size_qty15] - ISNULL([size_qtycancel15], 0)), ([size_numcode16], [size_qty16] - ISNULL([size_qtycancel16], 0)), ([size_numcode17], [size_qty17] - ISNULL([size_qtycancel17], 0)), ([size_numcode18], [size_qty18] - ISNULL([size_qtycancel18], 0)), ([size_numcode19], [size_qty19] - ISNULL([size_qtycancel19], 0)), ([size_numcode20], [size_qty20] - ISNULL([size_qtycancel20], 0)), ([size_numcode21], [size_qty21] - ISNULL([size_qtycancel21], 0)), ([size_numcode22], [size_qty22] - ISNULL([size_qtycancel22], 0)), ([size_numcode23], [size_qty23] - ISNULL([size_qtycancel23], 0)), ([size_numcode24], [size_qty24] - ISNULL([size_qtycancel24], 0)), ([size_numcode25], [size_qty25] - ISNULL([size_qtycancel25], 0)), ([size_numcode26], [size_qty26] - ISNULL([size_qtycancel26], 0)), ([size_numcode27], [size_qty27] - ISNULL([size_qtycancel27], 0)), ([size_numcode28], [size_qty28] - ISNULL([size_qtycancel28], 0)), ([size_numcode29], [size_qty29] - ISNULL([size_qtycancel29], 0)), ([size_numcode30], [size_qty30] - ISNULL([size_qtycancel30], 0)), ([size_numcode31], [size_qty31] - ISNULL([size_qtycancel31], 0)), ([size_numcode32], [size_qty32] - ISNULL([size_qtycancel32], 0)), ([size_numcode33], [size_qty33] - ISNULL([size_qtycancel33], 0)), ([size_numcode34], [size_qty34] - ISNULL([size_qtycancel34], 0)), ([size_numcode35], [size_qty35] - ISNULL([size_qtycancel35], 0)), ([size_numcode36], [size_qty36] - ISNULL([size_qtycancel36], 0)), ([size_numcode37], [size_qty37] - ISNULL([size_qtycancel37], 0)), ([size_numcode38], [size_qty38] - ISNULL([size_qtycancel38], 0)), ([size_numcode39], [size_qty39] - ISNULL([size_qtycancel39], 0)), ([size_numcode40], [size_qty40] - ISNULL([size_qtycancel40], 0))) AS sr([size_numcode], [size_qty])
						WHERE  sr.size_qty > 0
								AND ord.isactive = 'Y'),
						CTE_PACKING
			AS       (SELECT   po,
									po_type,
									mo_no,
									order_qty,
									shipping_method,
									shipping_destination,
									brand_name,
									factory_shoes_style,
									cust_shoes_style,
									color_sn,
									xf_date,
									CONCAT('"', mo_no, '":{', STRING_AGG(CAST (CONCAT('"', size_numcode, '":', CAST (size_qty AS INT)) AS NVARCHAR (MAX)), ',') WITHIN GROUP (ORDER BY CAST (size_numcode AS FLOAT) ASC), '}') AS mo_packing
						FROM     CTE
						GROUP BY po, po_type, mo_no, order_qty, shipping_method, shipping_destination, brand_name, factory_shoes_style, cust_shoes_style, color_sn, xf_date),
						CTE_SIZE_LEDGER
			AS       (SELECT   po,
									size_numcode,
									SUM(CAST(ISNULL(size_qty, 0) AS INT)) AS total_qty
						FROM     CTE
						GROUP BY po, size_numcode),
						CTE_OUTBOUND_EPCS
			AS       (SELECT EPC_Code, size_code, po
						FROM   DV_DATA_LAKE.dbo.dv_InvRFIDrecorddet
						WHERE  station_suffix = '103' ${useCutoff ? 'AND record_time < @cutoff' : ''}
						UNION
						SELECT EPC_Code, size_code, po
						FROM   DV_DATA_LAKE.dbo.dv_InvRFIDrecorddet_backup_Daily
						WHERE  station_suffix = '103' ${useCutoff ? 'AND record_time < @cutoff' : ''}),
						CTE_OUTBOUND_PROGRESS
			AS       (SELECT   po,
									size_code AS size_numcode,
									COUNT(EPC_Code) AS shipped_out_qty
						FROM     CTE_OUTBOUND_EPCS
						GROUP BY po, size_code),
						CTE_PROGRESS
			AS       (SELECT   sl.po,
									CONCAT('{', STRING_AGG(CAST (CONCAT('"', sl.size_numcode, '":{"order_qty":', sl.total_qty, ',"shipped_out_qty":', ISNULL(ob.shipped_out_qty, 0), '}') AS NVARCHAR (MAX)), ',') WITHIN GROUP (ORDER BY CAST (sl.size_numcode AS FLOAT) ASC), '}') AS shipping_progress
						FROM     CTE_SIZE_LEDGER AS sl
									LEFT OUTER JOIN
									CTE_OUTBOUND_PROGRESS AS ob
									ON ob.po = sl.po
										AND ob.size_numcode = sl.size_numcode
						GROUP BY sl.po)
			SELECT   pk.po,
						pk.order_qty,
						pk.shipping_method,
						pk.shipping_destination,
						pk.brand_name,
						pk.factory_shoes_style,
						pk.cust_shoes_style,
						pk.color_sn,
						pk.xf_date,
						CONCAT('{', STRING_AGG(pk.mo_packing, ','), '}') AS packing,
						MAX(prg.shipping_progress) AS shipping_progress
			FROM     CTE_PACKING AS pk
						INNER JOIN
						CTE_PROGRESS AS prg
						ON prg.po = pk.po
			GROUP BY pk.po, pk.order_qty, pk.shipping_method, pk.shipping_destination, pk.brand_name, pk.factory_shoes_style, pk.cust_shoes_style, pk.color_sn, pk.xf_date;
		`
}

export const PURCHASE_ORDERS_SQL = purchaseOrdersSql(true)
