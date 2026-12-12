USE DV_DATA_LAKE;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE VIEW [dbo].[dvview_invinb]
AS
SELECT *,
       (SELECT   MAX(record_time)
        FROM     dv_InvRFIDrecorddet_backup_Daily AS x
        WHERE    x.mo_no = mst.mo_no
                 AND x.isactive = 'Y'
                 AND x.rfid_status = 'A'
        GROUP BY x.mo_no) AS last_inbound_time
FROM   (SELECT   (TRIM(a.shoestyle_codecust) + '/' + TRIM(d.shoestyle_codefactory)) AS shoes_style,
                 (TRIM(a.color_sn) + '/' + TRIM(c.mat_ecolor)) AS color,
                 e.brand_name,
                 a.mo_no,
                 b.mo_totalqty AS mo_qty,
                 SUM(ISNULL(inv_istotalqty, 0) + ISNULL(inv_manualqty, 0) - ISNULL(inv_manualqtyout, 0) - ISNULL(inv_ostotalqty, 0)) AS inbound_qty,
                 0 AS inspected_qty,
                 (SELECT   IIF (LEN(d.size_numcode) = 1, '0' + d.size_numcode, d.size_numcode) AS size_numcode,
                           CAST (SUM(ISNULL(d.inv_istotalqty, 0) + ISNULL(d.inv_manualqty, 0) - ISNULL(d.inv_manualqtyout, 0) - ISNULL(d.inv_ostotalqty, 0)) AS INT) AS qty
                  FROM     DV_DATA_LAKE.dbo.dv_invprodmst AS d
                  WHERE    d.mo_no = a.mo_no
                           AND d.isactive = 'Y'
                           AND d.inv_type = 'FG'
                  GROUP BY IIF (LEN(d.size_numcode) = 1, '0' + d.size_numcode, d.size_numcode)
                  HAVING   SUM(ISNULL(inv_istotalqty, 0) + ISNULL(inv_manualqty, 0) - ISNULL(inv_manualqtyout, 0) - ISNULL(inv_ostotalqty, 0)) <> 0
                  ORDER BY RIGHT('0000' + IIF (CHARINDEX('.', IIF (LEN(d.size_numcode) = 1, '0' + d.size_numcode, d.size_numcode)) > 0, IIF (LEN(d.size_numcode) = 1, '0' + d.size_numcode, d.size_numcode), IIF (LEN(d.size_numcode) = 1, '0' + d.size_numcode, d.size_numcode) + '.0'), 5) ASC
                  FOR      JSON PATH) AS inv_sizes
        FROM     dv_invprodmst AS a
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
                 LEFT OUTER JOIN
                 wuerp_vnrd.dbo.ta_brand AS e
                 ON e.isactive = 'Y'
                    AND e.custbrand_id = b.custbrand_id
        WHERE    A.shoestyle_codecust IS NOT NULL
                 AND inv_type = 'FG'
                 AND b.cofactory_code = 'VA1'
        GROUP BY a.mo_no, b.mo_totalqty, (TRIM(a.shoestyle_codecust) + '/' + TRIM(d.shoestyle_codefactory)), (TRIM(a.color_sn) + '/' + TRIM(c.mat_ecolor)), e.brand_name
        HAVING   SUM(ISNULL(inv_istotalqty, 0) + ISNULL(inv_manualqty, 0) - ISNULL(inv_manualqtyout, 0) - ISNULL(inv_ostotalqty, 0)) <> 0) AS mst;