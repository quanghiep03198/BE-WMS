USE DV_DATA_LAKE;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE VIEW [dbo].[dvview_invoub]
AS
WITH     CTE_OubQty
AS       (SELECT   PO,
                   SUM(ISNULL(inv_ostotalqty, 0)) AS oub_QTY,
                   shoestyle_codecust,
                   color_sn
          FROM     dv_invprodmst
          WHERE    shoestyle_codecust IS NOT NULL
                   AND inv_type = 'FG'
          GROUP BY PO, shoestyle_codecust, color_sn
          HAVING   SUM(ISNULL(inv_ostotalqty, 0) + ISNULL(inv_manualqtyout, 0)) > 0)
SELECT   TRIM(e.shoestyle_codecust) + '/' + TRIM(d.shoestyle_codefactory) AS shoes_style,
         ISNULL(TRIM(c.color_sn), '') + '/' + ISNULL(TRIM(c.mat_ecolor), '') AS color,
         br.brand_name,
         IIF (SUM(ISNULL(q.oub_QTY, 0)) = 0, NULL, (SELECT   MAX(record_time)
                                                    FROM     dv_InvRFIDrecorddet_backup_Daily AS x
                                                    WHERE    SUM(ISNULL(q.oub_QTY, 0)) > 0
                                                             AND x.isactive = 'Y'
                                                             AND x.rfid_status = 'B'
                                                             AND x.po = po.po
                                                    GROUP BY x.po)) AS last_outbound_time,
         po.po,
         MAX(a.or_deliverdate_confirm) AS outbound_date,
         SUM(a.or_totalqty - a.or_totalcqty) AS po_qty,
         SUM(ISNULL(q.oub_QTY, 0)) AS outbound_qty,
         (SELECT   [size_numcode],
                   SUM([size_qty]) AS qty
          FROM     (--合併 訂單PO
                    SELECT IIF (ISNULL(or_custpoone, '') <> '', or_custpoone, or_custpo) AS PO,
                           size_numcode01,
                           size_numcode02,
                           size_numcode03,
                           size_numcode04,
                           size_numcode05,
                           size_numcode06,
                           size_numcode07,
                           size_numcode08,
                           size_numcode09,
                           size_numcode10,
                           size_numcode11,
                           size_numcode12,
                           size_numcode13,
                           size_numcode14,
                           size_numcode15,
                           size_numcode16,
                           size_numcode17,
                           size_numcode18,
                           size_numcode19,
                           size_numcode20,
                           size_numcode21,
                           size_numcode22,
                           size_numcode23,
                           size_numcode24,
                           size_numcode25,
                           size_numcode26,
                           size_numcode27,
                           size_numcode28,
                           size_numcode29,
                           size_numcode30,
                           size_numcode31,
                           size_numcode32,
                           size_numcode33,
                           size_numcode34,
                           size_numcode35,
                           size_numcode36,
                           size_numcode37,
                           size_numcode38,
                           size_numcode39,
                           size_numcode40,
                           size_qty01,
                           size_qty02,
                           size_qty03,
                           size_qty04,
                           size_qty05,
                           size_qty06,
                           size_qty07,
                           size_qty08,
                           size_qty09,
                           size_qty10,
                           size_qty11,
                           size_qty12,
                           size_qty13,
                           size_qty14,
                           size_qty15,
                           size_qty16,
                           size_qty17,
                           size_qty18,
                           size_qty19,
                           size_qty20,
                           size_qty21,
                           size_qty22,
                           size_qty23,
                           size_qty24,
                           size_qty25,
                           size_qty26,
                           size_qty27,
                           size_qty28,
                           size_qty29,
                           size_qty30,
                           size_qty31,
                           size_qty32,
                           size_qty33,
                           size_qty34,
                           size_qty35,
                           size_qty36,
                           size_qty37,
                           size_qty38,
                           size_qty39,
                           size_qty40
                    FROM   wuerp_vnrd.dbo.ta_ordermst AS apo
                           LEFT OUTER JOIN
                           wuerp_vnrd.dbo.ta_manufactursizerun AS bpo
                           ON bpo.mo_templink = apo.mo_templink
                              AND bpo.isactive = 'Y'
                           INNER JOIN
                           wuerp_vnrd.dbo.ta_productmst AS cpo
                           ON cpo.mat_code = apo.mat_code
                              AND cpo.isactive = 'Y'
                           INNER JOIN
                           wuerp_vnrd.dbo.ta_shoefactorymst AS dpo
                           ON dpo.shoestyle_systemcodefty = cpo.shoestyle_systemcodefty
                              AND dpo.isactive = 'Y'
                           LEFT OUTER JOIN
                           wuerp_vnrd.dbo.ta_shoestylecolor AS epo
                           ON epo.isactive = 'Y'
                              AND cpo.shoestyle_templink = epo.shoestyle_templink
                    WHERE  IIF (ISNULL(apo.or_custpoone, '') <> '', apo.or_custpoone, apo.or_custpo) = po.po
                           AND TRIM(epo.shoestyle_codecust) + '/' + TRIM(dpo.shoestyle_codefactory) = TRIM(e.shoestyle_codecust) + '/' + TRIM(d.shoestyle_codefactory)
                           AND ISNULL(TRIM(cpo.color_sn), '') + '/' + ISNULL(TRIM(cpo.mat_ecolor), '') = ISNULL(TRIM(c.color_sn), '') + '/' + ISNULL(TRIM(c.mat_ecolor), '')
                           AND apo.status_outstore <> '1032' --20250616新加上出庫完成 
                           AND apo.or_cancel = '0'
                           AND apo.isactive = 'Y') AS apo2 UNPIVOT (size_numcode FOR size_num IN (size_numcode01, size_numcode02, size_numcode03, size_numcode04, size_numcode05, size_numcode06, size_numcode07, size_numcode08, size_numcode09, size_numcode10, size_numcode11, size_numcode12, size_numcode13, size_numcode14, size_numcode15, size_numcode16, size_numcode17, size_numcode18, size_numcode19, size_numcode20, size_numcode21, size_numcode22, size_numcode23, size_numcode24, size_numcode25, size_numcode26, size_numcode27, size_numcode28, size_numcode29, size_numcode30, size_numcode31, size_numcode32, size_numcode33, size_numcode34, size_numcode35, size_numcode36, size_numcode37, size_numcode38, size_numcode39, size_numcode40)) AS Unsize_numcode UNPIVOT (size_qty FOR qty IN (size_qty01, size_qty02, size_qty03, size_qty04, size_qty05, size_qty06, size_qty07, size_qty08, size_qty09, size_qty10, size_qty11, size_qty12, size_qty13, size_qty14, size_qty15, size_qty16, size_qty17, size_qty18, size_qty19, size_qty20, size_qty21, size_qty22, size_qty23, size_qty24, size_qty25, size_qty26, size_qty27, size_qty28, size_qty29, size_qty30, size_qty31, size_qty32, size_qty33, size_qty34, size_qty35, size_qty36, size_qty37, size_qty38, size_qty39, size_qty40)) AS Unsize_qty
          WHERE    RIGHT(size_num, 2) = RIGHT(qty, 2)
                   AND size_qty > 0
          GROUP BY PO, [size_numcode]
          ORDER BY RIGHT('0000' + IIF (CHARINDEX('.', size_numcode) > 0, size_numcode, size_numcode + '.0'), 5) ASC
          FOR      JSON PATH) AS inv_sizes
FROM     (SELECT   DISTINCT mat_code,
                            or_custpoone,
                            or_custpo,
                            type_order,
                            MAX(or_deliverdate_confirm) AS or_deliverdate_confirm,
                            SUM(or_totalqty) AS or_totalqty,
                            SUM(or_totalcqty) AS or_totalcqty
          FROM     wuerp_vnrd.dbo.ta_ordermst
          WHERE    status_outstore <> '1032' --20250616新加上出庫完成 
                   AND status_cancel <> 'B' --20250827新加上不能取消
          GROUP BY mat_code, or_custpoone, or_custpo, type_order) AS a
         INNER JOIN
         wuerp_vnrd.dbo.ta_productmst AS c
         ON c.mat_code = a.mat_code
            AND c.isactive = 'Y'
         LEFT OUTER JOIN
         wuerp_vnrd.dbo.ta_brand AS br
         ON br.isactive = 'Y'
            AND br.custbrand_id = c.custbrand_id
         INNER JOIN
         wuerp_vnrd.dbo.ta_shoefactorymst AS d
         ON d.shoestyle_systemcodefty = c.shoestyle_systemcodefty
            AND d.isactive = 'Y'
         LEFT OUTER JOIN
         wuerp_vnrd.dbo.ta_shoestylecolor AS e
         ON e.isactive = 'Y'
            AND c.shoestyle_templink = e.shoestyle_templink
         CROSS APPLY (SELECT IIF (ISNULL(a.or_custpoone, '') <> '', a.or_custpoone, a.or_custpo) AS po) AS po
         LEFT OUTER JOIN
         CTE_OubQty AS q
         ON q.PO = po.po
            AND e.shoestyle_codecust = q.shoestyle_codecust
            AND c.color_sn = q.color_sn
WHERE    a.type_order = 'A'
         AND e.shoestyle_codecust + '/' + d.shoestyle_codefactory IS NOT NULL
         AND e.shoestyle_codecust + '/' + d.shoestyle_codefactory + ISNULL(c.color_sn, '') + '/' + ISNULL(c.mat_ecolor, '') IN (SELECT   (a.shoestyle_codecust + '/' + d.shoestyle_codefactory) + ISNULL(A.color_sn, '') + '/' + ISNULL(c.mat_ecolor, '') AS shoestyle
                                                                                                                                FROM     DV_DATA_LAKE.dbo.dv_invprodmst AS a WITH (NOLOCK)
                                                                                                                                         LEFT OUTER JOIN
                                                                                                                                         wuerp_vnrd.dbo.ta_manufacturmst AS b
                                                                                                                                         ON b.mo_no = a.MO_NO
                                                                                                                                            AND b.isactive = 'Y'
                                                                                                                                         LEFT OUTER JOIN
                                                                                                                                         wuerp_vnrd.dbo.ta_productmst AS c
                                                                                                                                         ON c.isactive = 'Y'
                                                                                                                                            AND c.mat_code = b.mat_code
                                                                                                                                         LEFT OUTER JOIN
                                                                                                                                         wuerp_vnrd.dbo.ta_shoefactorymst AS d
                                                                                                                                         ON d.isactive = 'Y'
                                                                                                                                            AND d.shoestyle_systemcodefty = c.shoestyle_systemcodefty
                                                                                                                                WHERE    a.shoestyle_codecust IS NOT NULL
                                                                                                                                         AND a.inv_type = 'FG'
                                                                                                                                GROUP BY a.shoestyle_codecust, d.shoestyle_codefactory, a.color_sn, c.mat_ecolor
                                                                                                                                HAVING   SUM(ISNULL(a.inv_istotalqty, 0) + ISNULL(a.inv_manualqty, 0) - ISNULL(a.inv_ostotalqty, 0) - ISNULL(a.inv_manualqtyout, 0)) > 0)
GROUP BY TRIM(e.shoestyle_codecust) + '/' + TRIM(d.shoestyle_codefactory), ISNULL(TRIM(c.color_sn), '') + '/' + ISNULL(TRIM(c.mat_ecolor), ''), po.po, br.brand_name;